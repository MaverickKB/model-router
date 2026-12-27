from __future__ import annotations

import asyncio
import ipaddress
import socket
import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit, urlunsplit

import httpx

from .adapters import CATALOG_ADAPTERS
from .contracts import EngineStatus, EngineView, ModelView
from .media import MEDIA_PATHS
from .network.announcements import listen
from .network.protocols import is_gateway_catalog, unavailable_reason
from .network.report import read_json, read_report
from .oauth import OAuthSession
from .routing import matches, selector_engine_reason
from .runtime_metadata import serving_limits
from .schema import Engine
from .store import Conflict, Store


@dataclass
class Observation:
    identity_locked: bool = field(default=False, init=False)
    engine_id: str
    models: list[ModelView] = field(default_factory=list)
    status: EngineStatus = "checking"
    checked_at: float = 0
    observed_at: float = 0
    latency_ms: float | None = None
    error: str = ""
    inflight: int = 0
    circuit_until: float = 0
    last_success: float | None = None
    probe_generation: int = 0
    background_inflight: int = 0
    circuit_reason: str = ""
    max_inflight: int | None = None


def _machine(url: str) -> tuple[str, int] | None:
    """The machine an endpoint names: (address, port). The path is not identity.

    Discovery used to match an existing engine by exact URL string, so a scan that
    reported http://192.0.2.91:8888/v1 never recognised the operator engine
    already configured at http://192.0.2.91:8888 and appended a second record
    for the same box. A hostname that is not an address proves nothing about which
    machine it is, so it returns None and the caller falls back to exact matching.
    """
    if not url:
        return None
    parts = urlsplit(url)
    host = (parts.hostname or "").lower().rstrip(".")
    if not host or host == "localhost":
        return None
    try:
        host = str(ipaddress.ip_address(host))
    except ValueError:
        return None
    try:
        port = parts.port
    except ValueError:
        # A malformed port on an IP literal must not end the refresh loop.
        return None
    return (host, port or (443 if parts.scheme == "https" else 80))


def _existing_engine(config, url: str):
    """Find the engine that already covers this endpoint, by machine not by string."""
    key = _machine(url)
    for engine in config.engines:
        if key is None:
            if url in engine.endpoint_urls:
                return engine
            continue
        if any(_machine(endpoint) == key for endpoint in engine.endpoint_urls):
            return engine
    return None


def _hostname_alias(base_url: str, hostname: str | None) -> str | None:
    """Build the reported host name at the endpoint's exact port and path."""
    value = (hostname or "").strip().rstrip(".")
    if not value or any(char.isspace() or char in "/\\" for char in value):
        return None
    try:
        ipaddress.ip_address(value)
    except ValueError:
        pass
    else:
        return None
    try:
        parts = urlsplit(base_url)
        host = f"[{value}]" if ":" in value else value
        netloc = host + (f":{parts.port}" if parts.port is not None else "")
        return Engine.validate_url(
            urlunsplit((parts.scheme, netloc, parts.path, "", ""))
        )
    except ValueError:
        return None


class DiscoveryService:
    def __init__(self, store: Store, http: httpx.AsyncClient):
        self.store = store
        self.http = http
        self.oauth = OAuthSession()
        self.observations: dict[str, Observation] = {}
        self.scan_lock = asyncio.Lock()
        self.probe_limit = asyncio.Semaphore(12)
        self.scanning = False
        self.last_scan = 0.0
        self.mdns_error = ""
        self.scan_error = ""
        self.mdns_candidates: set[str] = set()
        self.pending: dict[str, dict] = {}
        self.started_at = time.time()

    def observation(self, engine_id: str) -> Observation:
        return self.observations.setdefault(engine_id, Observation(engine_id))

    async def headers(self, engine: Engine) -> dict[str, str]:
        key = self.store.secret(engine.id)
        if not key:
            return {}
        if engine.credential_type != "static":
            token, rotated = await self.oauth.access_token(
                engine.credential_type, key, self.http
            )
            if rotated:
                await asyncio.to_thread(self.store.set_secret, engine.id, rotated)
            return {"Authorization": f"Bearer {token}"}
        return {"Authorization": f"Bearer {key}"}

    async def probe(self, engine: Engine) -> list[ModelView]:
        if engine.fixed_catalog:
            # Local media servers may expose only their inference endpoints.
            # Check the paths without uploading content or generating output.
            headers = await self.headers(engine)
            for capability, path in MEDIA_PATHS.items():
                if not any(capability in model.capabilities for model in engine.model_settings.values()):
                    continue
                async with self.http.stream("OPTIONS", engine.base_url + path, headers=headers, timeout=5) as response:
                    allowed = response.headers.get("allow", "").upper().split(",")
                    if not response.is_success and not (
                        response.status_code == 405 and "POST" in [method.strip() for method in allowed]
                    ):
                        raise ValueError(f"Media endpoint did not confirm {path}")
            body = {"data": [{"id": name} for name in engine.model_settings]}
        else:
            body = await CATALOG_ADAPTERS[engine.catalog_protocol].read(
                self.http,
                engine.base_url,
                await self.headers(engine),
            )
        if engine.source in {
            "network",
            "mDNS",
            "discovery",
            "registration",
        } and is_gateway_catalog(body):
            raise ValueError(
                "Discovered relay catalog requires an explicit connection policy"
            )
        models = []
        for row in body["data"]:
            if (
                not isinstance(row, dict)
                or not isinstance(row.get("id"), str)
                or not row["id"].strip()
                or len(row["id"]) > 1024
                or any(ord(char) < 32 or ord(char) == 127 for char in row["id"])
            ):
                continue
            model_id = row["id"]
            override = engine.model_settings.get(model_id)
            capabilities = list(engine.capabilities)
            stated = row.get("capabilities")
            if isinstance(stated, dict):
                capabilities = [k for k in capabilities if stated.get(k) is not False]
                capabilities = list(
                    dict.fromkeys(
                        capabilities
                        + [
                            k
                            for k, value in stated.items()
                            if value is True
                            and k in {
                                "text", "tools", "vision", "streaming", "decision",
                                "video", "coding", "reasoning", *MEDIA_PATHS,
                            }
                        ]
                    )
                )
            if isinstance(stated, list):
                capabilities = [value for value in stated if isinstance(value, str)]
            if override:
                capabilities = override.capabilities
            context = row.get("context_length") or row.get("max_model_len")
            if override and override.context_length and not self.follows_host(engine):
                context = override.context_length
            models.append(
                {
                    "id": model_id,
                    "capabilities": capabilities,
                    "context_length": context
                    if type(context) is int and context > 0
                    else None,
                    # Routable iff the host advertises it, the engine's patterns
                    # allow it, and the host has not declared it unavailable.
                    # No operator flag participates.
                    "enabled": matches(model_id, engine.model_patterns)
                    and not unavailable_reason(row),
                    **(
                        {"loaded": row["loaded"]}
                        if isinstance(row.get("loaded"), bool)
                        else {}
                    ),
                }
            )
        if not models:
            raise ValueError("No enabled models are advertised by this endpoint")
        return models

    async def refresh_engine(self, engine: Engine):
        obs = self.observation(engine.id)
        obs.probe_generation += 1
        generation = obs.probe_generation

        def current_probe():
            return (
                generation == obs.probe_generation
                and next(
                    (e for e in self.store.config().engines if e.id == engine.id), None
                )
                == engine
            )

        started = time.monotonic()
        try:
            async with self.probe_limit:
                models = await self.probe(engine)
                limits = {}
                if self.follows_host(engine):
                    limits = await serving_limits(self.http, engine, await self.headers(engine))
            # A removed or edited endpoint cannot be restored by an older probe.
            if not current_probe():
                return
            obs.models = models
            for model in models:
                if model["context_length"] is None:
                    model["context_length"] = limits.get("context_length")
            obs.max_inflight = limits.get("max_inflight")
            obs.observed_at = time.time()
            obs.status = "draining" if engine.draining else "available"
            obs.error = ""
            if obs.circuit_reason == "transport" and not engine.fixed_catalog:
                obs.circuit_until = 0
                obs.circuit_reason = ""
            obs.latency_ms = round((time.monotonic() - started) * 1000)
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError) as exc:
            if not current_probe():
                return
            # One failed poll does not invalidate a recent successful catalog.
            # Its original timestamp still expires under the saved stale policy.
            if (self.follows_host(engine) and obs.models
                    and time.time() - obs.observed_at <= self.store.config().discovery.stale_seconds):
                return
            obs.status = "offline"
            obs.models = []
            # Only class/status is retained. Upstream bodies and credentials are not logged.
            if isinstance(exc, httpx.InvalidURL):
                obs.error = "Endpoint URL is invalid"
            elif isinstance(exc, httpx.HTTPStatusError):
                obs.error = f"Catalog HTTP {exc.response.status_code}"
            elif isinstance(exc, ValueError):
                obs.error = str(exc)
            else:
                obs.error = "Endpoint did not answer"
        finally:
            if current_probe():
                obs.checked_at = time.time()

    async def refresh(self):
        await self.consume_network()
        config = self.store.config()
        await asyncio.gather(*(self.refresh_engine(e) for e in config.engines))

    def views(self) -> list[EngineView]:
        config = self.store.config()
        now = time.time()
        result = []
        for engine in config.engines:
            obs = self.observation(engine.id)
            status = obs.status
            models = obs.models
            if not engine.enabled:
                status = "disabled"
            elif not engine.model_patterns:
                status = "unconfigured"
            elif (
                obs.observed_at
                and now - obs.observed_at > config.discovery.stale_seconds
            ):
                status, models = "stale", []
            elif obs.circuit_until > now:
                status = "unavailable"
            elif engine.draining or obs.identity_locked:
                status = "draining"
            result.append(
                {
                    **engine.model_dump(),
                    "has_credential": bool(self.store.secret(engine.id)),
                    "models": models,
                    "status": status,
                    "checked_at": obs.checked_at,
                    "observed_at": obs.observed_at,
                    "latency_ms": obs.latency_ms,
                    "error": obs.error,
                    "inflight": obs.inflight,
                    "background_inflight": obs.background_inflight,
                    "last_success": obs.last_success,
                    "max_inflight": obs.max_inflight or engine.max_inflight,
                }
            )
        return result

    def recovery_warnings(self) -> list[str]:
        """One route notice after fifteen minutes without serving evidence."""
        warnings = []
        engines = self.views()
        overdue = set()
        for event in self.store.events():
            since = event.get("recovering_since")
            if (since and time.time() - since >= 900
                    and event["status"] in {"routing", "recovering", "waiting", "running"}):
                overdue.add(event["requested"])
        for route in self.store.config().routes:
            if not route.enabled or route.recovery_seconds == 0 or not route.primary.hosts:
                continue
            latest = self.started_at
            available = False
            for engine in engines:
                if not engine["enabled"] or selector_engine_reason(route.primary, engine):
                    continue
                latest = max(latest, engine["observed_at"])
                if engine["status"] == "available" and engine["models"]:
                    available = True
                    break
            if route.name in overdue or (not available and time.time() - latest >= 900):
                warnings.append(f"Route {route.name!r} has been waiting for recovery for 15 minutes; connected requests remain queued")
        return warnings

    def follows_host(self, engine: Engine) -> bool:
        if engine.fixed_catalog:
            return False
        view = engine.model_dump()
        for route in self.store.config().routes:
            if not route.enabled:
                continue
            for selector in (route.primary, route.fallback):
                if selector and selector.hosts and not selector_engine_reason(selector, view):
                    return True
        return False

    async def refresh_route(self, name: str):
        await self.consume_network()
        config = self.store.config()
        route = next((route for route in config.routes if route.name == name), None)
        if route is None:
            return
        tasks = []
        for engine in config.engines:
            for selector in (route.primary, route.fallback):
                if selector and not selector_engine_reason(selector, engine.model_dump()):
                    tasks.append(self.refresh_engine(engine))
                    break
        await asyncio.gather(*tasks)

    def pending_views(self) -> list[dict]:
        config = self.store.config()
        registered = {url for e in config.engines for url in e.endpoint_urls} | set(
            config.discovery.ignored_urls
        )
        expiry = max(
            config.discovery.interval_seconds * 2, config.discovery.stale_seconds
        )
        return [
            p
            for url, p in self.pending.items()
            if url not in registered and time.time() - p["seen_at"] <= expiry
        ]

    async def trusted_host(self, hostname: str) -> bool:
        policy = self.store.config().discovery
        targets = policy.targets
        for route in self.store.config().routes:
            if not route.enabled:
                continue
            for selector in (route.primary, route.fallback):
                if selector and hostname.lower().rstrip(".") in selector.hosts:
                    return True
        try:
            if policy.include_loopback and ipaddress.ip_address(hostname).is_loopback:
                return True
        except ValueError:
            pass
        if hostname in targets:
            return True
        try:
            addresses = await asyncio.to_thread(socket.getaddrinfo, hostname, None)
            ips = {ipaddress.ip_address(row[4][0]) for row in addresses}
        except (OSError, ValueError):
            return False
        for target in targets:
            try:
                net = ipaddress.ip_network(target, strict=False)
                if ips and all(ip in net for ip in ips):
                    return True
            except ValueError:
                try:
                    configured = await asyncio.to_thread(
                        socket.getaddrinfo, target, None
                    )
                    if ips and ips <= {
                        ipaddress.ip_address(row[4][0]) for row in configured
                    }:
                        return True
                except (OSError, ValueError):
                    pass
        return False

    async def discover_url(
        self,
        url: str,
        source="discovery",
        capabilities=None,
        name=None,
        catalog_protocol="openai",
        hostname=None,
    ) -> str | None:
        reported_hostname = (hostname or "").strip().rstrip(".") or None
        display_name = (
            reported_hostname or name or urlsplit(url).hostname or "Discovered engine"
        )
        alias = _hostname_alias(url, reported_hostname)
        try:
            candidate = Engine(
                name=display_name,
                base_url=url,
                aliases=[alias] if alias else [],
                source=source,
                name_source="discovered" if source != "manual" else "operator",
                catalog_protocol=catalog_protocol,
                capabilities=capabilities
                if capabilities is not None
                else ["text", "streaming"],
            )
        except ValueError:
            return None
        config = self.store.config()
        if source != "manual" and not await self.trusted_host(
            urlsplit(candidate.base_url).hostname or ""
        ):
            return None
        if candidate.base_url in config.discovery.ignored_urls:
            self.pending.pop(candidate.base_url, None)
            return None
        existing = _existing_engine(config, candidate.base_url)
        if existing:
            self.pending.pop(candidate.base_url, None)
            changed = False
            if alias and alias not in existing.endpoint_urls:
                existing.aliases.append(alias)
                changed = True
            if (
                reported_hostname
                and existing.name_source == "discovered"
                and existing.name != reported_hostname
            ):
                existing.name = reported_hostname
                changed = True
            if changed:
                try:
                    await asyncio.to_thread(self.store.save, config)
                except Conflict:
                    return None
            return existing.id
        try:
            async with self.probe_limit:
                models = await self.probe(candidate)
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError):
            return None
        config = self.store.config()
        if candidate.base_url in config.discovery.ignored_urls:
            return None
        follows_host = self.follows_host(candidate)
        if not config.discovery.auto_register and not follows_host:
            self.pending[candidate.base_url] = {
                "name": candidate.name,
                "base_url": candidate.base_url,
                "models": models,
                "capabilities": candidate.capabilities,
                "catalog_protocol": candidate.catalog_protocol,
                "seen_at": time.time(),
            }
            return None
        existing = _existing_engine(config, candidate.base_url)
        if existing:
            changed = False
            if alias and alias not in existing.endpoint_urls:
                existing.aliases.append(alias)
                changed = True
            if (
                reported_hostname
                and existing.name_source == "discovered"
                and existing.name != reported_hostname
            ):
                existing.name = reported_hostname
                changed = True
            if changed:
                try:
                    await asyncio.to_thread(self.store.save, config)
                except Conflict:
                    return None
            return existing.id
        self.pending.pop(candidate.base_url, None)
        config.engines.append(candidate)
        try:
            await asyncio.to_thread(self.store.save, config)
        except Conflict:
            return None
        obs = self.observation(candidate.id)
        obs.models, obs.status = models, "available"
        obs.checked_at = obs.observed_at = time.time()
        await self.refresh_engine(candidate)
        return candidate.id

    async def consume_network(self):
        report = await asyncio.to_thread(read_report, self.store.discovery_directory)
        if not self.store.config().discovery.enabled:
            manual = await asyncio.to_thread(
                read_json, self.store.discovery_directory / "request.json", {}
            )
            if not manual.get("id") or manual["id"] != report.get("job_id"):
                return
        automatic = await asyncio.to_thread(read_report, self.store.discovery_directory / "automatic")
        hosts = [*report.get("hosts", []), *automatic.get("hosts", [])]
        for host in hosts:
            for service in host.get("services", []):
                if (
                    service.get("status") == "model_service"
                    and service.get("protocol") == "openai"
                    and not service.get("catalog_conflict")
                    and service.get("models")
                ):
                    await self.discover_url(
                        service["base_url"],
                        "network",
                        service.get("capabilities"),
                        catalog_protocol=service.get(
                            "catalog_adapter", service.get("protocol", "openai")
                        ),
                        hostname=host.get("name"),
                    )

    async def scan(self):
        async with self.scan_lock:
            self.scanning = True
            try:
                await self.consume_network()
                self.scan_error = ""
                for url in list(self.mdns_candidates):
                    if await self.trusted_host(urlsplit(url).hostname or ""):
                        await self.discover_url(url, "mDNS")
            except (OSError, ValueError, RuntimeError) as error:
                self.scan_error = str(error)
            finally:
                self.scanning = False
                self.last_scan = time.time()

    async def run(self):
        scan_task = None
        mdns_task = None
        try:
            while True:
                config = self.store.config()
                if config.discovery.enabled and config.discovery.mdns:
                    if mdns_task is None or mdns_task.done():
                        self.mdns_error = ""
                        mdns_task = asyncio.create_task(self.mdns())
                elif mdns_task and not mdns_task.done():
                    mdns_task.cancel()
                    await asyncio.gather(mdns_task, return_exceptions=True)
                    self.mdns_candidates.clear()
                try:
                    await self.refresh()
                except (OSError, ValueError, RuntimeError, TypeError) as error:
                    # One malformed discovery report must not stop every later poll.
                    self.scan_error = str(error)
                if (
                    config.discovery.enabled
                    and time.time() - self.last_scan
                    >= config.discovery.interval_seconds
                    and (scan_task is None or scan_task.done())
                ):
                    scan_task = asyncio.create_task(self.scan())
                await asyncio.sleep(config.discovery.refresh_seconds)
        finally:
            for task in (scan_task, mdns_task):
                if task and not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)

    async def mdns(self):
        try:
            await listen(
                self.mdns_candidates,
                self.trusted_host,
                self.store.config().discovery.max_addresses,
            )
        except (RuntimeError, OSError) as error:
            self.mdns_error = str(error)
