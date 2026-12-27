"""Authentication only. Routing permissions are enforced separately by routing.decide."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import os
import secrets
import time
from collections import OrderedDict
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .accounts.principal import derive_principal, level_for
from .request_policy import internal_address, resolve_unkeyed_policy
from .schema import Client
from .security.credentials import bootstrap_key, digest, verify
from .security.limits import RateLimit
from .store import Store


def forwarded_request(request: Request) -> bool:
    # Forwarding headers can remove implicit local trust, never grant it.
    for name in ("forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"):
        if name in request.headers:
            return True
    return False


def origin_allowed(request: Request) -> bool:
    origin = urlsplit(request.headers.get("Origin", ""))
    # The browser may reach the same service through its canonical URL or an
    # SSH tunnel. Authentication is checked separately from this CSRF test.
    targets = [str(request.base_url), os.environ.get("MODEL_ROUTER_PUBLIC_URL", "")]
    return bool(origin.scheme and origin.netloc) and any(
        (origin.scheme, origin.netloc)
        == (urlsplit(target).scheme, urlsplit(target).netloc)
        for target in targets
        if target
    )


def cookie_secure(request: Request) -> bool:
    return (
        urlsplit(
            request.headers.get("Origin")
            or os.environ.get("MODEL_ROUTER_PUBLIC_URL", str(request.url))
        ).scheme
        == "https"
    )


class Identity:
    def __init__(self, store: Store):
        self.store = store
        self.sessions: OrderedDict[str, float] = OrderedDict(store.operator_sessions())
        self.verification_slots = asyncio.Semaphore(4)
        self.login_limit = RateLimit(capacity=10, period=60)
        self.operator_token_digest: bytes | None = None
        self.registration_limit = RateLimit(capacity=10, period=60)
        self._device_touched: dict[str, float] = {}
        supplied = os.environ.get("MODEL_ROUTER_ADMIN_TOKEN")
        self.admin_verifier = store.operator_verifier()
        if supplied:
            self.admin_verifier = digest(supplied)
            store.set_operator_verifier(self.admin_verifier)
        elif (
            not self.admin_verifier
            and store.config().security.operator_auth_enabled
        ):
            self.install_bootstrap_key()

    def install_bootstrap_key(self) -> str:
        """Mint an operator key only when sign-in is (or is becoming) required."""
        token = bootstrap_key(self.store.directory)
        self.admin_verifier = digest(token)
        self.store.set_operator_verifier(self.admin_verifier)
        return token

    def origin_allowed(self, request: Request) -> bool:
        return origin_allowed(request)

    @staticmethod
    def setup_source_allowed(request: Request) -> bool:
        """Allow first-use setup only from a source that is not publicly routed."""
        try:
            source = ipaddress.ip_address(request.client.host)
        except (ValueError, AttributeError):
            return False
        return not source.is_global and not forwarded_request(request)

    async def operator(self, request: Request) -> bool:
        if self.store.setup_required and self.setup_source_allowed(request):
            return True
        policy = self.store.config().security
        # A portal browser needs independent administrator credentials, even
        # when it connects through an otherwise trusted local address.
        if (
            not policy.operator_auth_enabled
            and not request.cookies.get("router_portal")
            and not forwarded_request(request)
        ):
            try:
                source = ipaddress.ip_address(request.client.host)
                allowed_hosts = {
                    "localhost",
                    "127.0.0.1",
                    "::1",
                    urlsplit(os.environ.get("MODEL_ROUTER_PUBLIC_URL", "")).hostname,
                }
                if request.url.hostname in allowed_hosts and any(
                    source in ipaddress.ip_network(value)
                    for value in policy.operator_networks
                ):
                    return True
            except (ValueError, AttributeError):
                pass
        now = time.time()
        expired = [key for key, expires in self.sessions.items() if expires <= now]
        for key in expired:
            self.sessions.pop(key, None)
        supplied = request.headers.get("Authorization", "")
        if supplied:
            if not supplied.startswith("Bearer "):
                return False
            token_digest = hashlib.sha256(supplied[7:].encode()).digest()
            if self.operator_token_digest and hmac.compare_digest(
                self.operator_token_digest, token_digest
            ):
                return True
            source = request.client.host if request.client else "unknown"
            self.login_limit.take(source)
            async with self.verification_slots:
                valid = await asyncio.to_thread(
                    verify, self.admin_verifier, supplied[7:]
                )
            if valid:
                self.operator_token_digest = token_digest
                self.login_limit.reset(source)
            return valid
        session = request.cookies.get("router_operator", "")
        key = hashlib.sha256(session.encode()).hexdigest()
        if key in self.sessions:
            self.sessions.move_to_end(key)
            return True
        return False

    async def require_operator(self, request: Request, mutation=False):
        if not await self.operator(request):
            raise HTTPException(401, "Sign in with an operator key")
        # Bearer clients do not rely on ambient browser credentials. Cookie writes
        # require a matching Origin even when the request omits it.
        if (
            mutation
            and (
                request.headers.get("Origin")
                or not request.headers.get("Authorization")
            )
            and not self.origin_allowed(request)
        ):
            raise HTTPException(403, "Settings require a same-origin operator request")

    async def identify(self, request: Request) -> Client:
        principal = await self._resolve(request)
        # The configured object is shared between concurrent clients.
        client = principal.model_copy()
        source = request.client.host if request.client else None
        client._internal_peer = internal_address(source) and not forwarded_request(request)
        return client

    async def _resolve(self, request: Request) -> Client:
        request.state.authentication_error = None
        # The proxy re-identifies before every attempt. Account state must
        # describe this identification only, so a path that establishes no
        # account never inherits the previous attempt's account.
        request.state.account_id = None
        request.state.key_id = None
        request.state.device_id = None
        request.state.principal_label = None
        expected = getattr(request.state, "portal_account_id", None)
        if expected is not None:
            account = await request.app.state.portal.require_account(request, True)
            if account["id"] != expected:
                raise HTTPException(403, "Portal account changed")
            level = level_for(self.store.config(), account["level_id"])
            if level is None:
                raise HTTPException(403, "Account level is unavailable")
            request.state.account_id = expected
            request.state.caller_key_present = True
            request.state.identity_basis = "portal_session"
            request.state.principal_label = f"{account['name']} · Web chat"
            principal = derive_principal(account, level, self.store)
            principal.allow_direct_models = False
            return principal
        auth = request.headers.get("Authorization", "")
        unusable_auth = bool(auth)
        if auth and auth[:7].casefold() == "bearer ":
            if auth[7:].startswith("mru_"):
                return await self._identify_account_key(request, auth[7:])
            # A number of OpenAI-compatible clients always send an API-key
            # header, even when the operator has not configured caller keys.
            # Resolve usable keys here, but let an unusable header continue
            # through the ordinary unkeyed policy path. Route gates decide
            # whether that request may proceed. This keeps open routes
            # compatible with those clients without weakening a gated route.
            async with self.verification_slots:
                client_id = await asyncio.to_thread(self.store.key_client, auth[7:])
            # Key verification yields to configuration updates. Evaluate the
            # policy as it exists after that work, including disable/removal.
            config = self.store.config()
            configured = next((c for c in config.clients if c.id == client_id), None)
            if configured is not None and not configured.enabled:
                raise HTTPException(401, "Client key is invalid or revoked")
            client = configured
            if client is not None:
                if client.source_networks:
                    try:
                        source = ipaddress.ip_address(request.client.host)
                        if not any(
                            source in ipaddress.ip_network(n, strict=False)
                            for n in client.source_networks
                        ):
                            raise HTTPException(
                                403, "Client key is not allowed from this source address"
                            )
                    except (ValueError, AttributeError):
                        raise HTTPException(
                            403, "Client key requires a permitted source address"
                        )
                request.state.identity_basis = "api_key"
                request.state.caller_key_present = True
                return client
        config = self.store.config()
        try:
            address = ipaddress.ip_address(request.client.host)
        except (ValueError, AttributeError):
            address = None
        if address is not None and not forwarded_request(request):
            principal = await self._identify_device(request, config, address)
            if principal is not None:
                return principal
        client, basis = resolve_unkeyed_policy(
            config, request.client.host if request.client else None
        )
        request.state.identity_basis = "unassigned" if unusable_auth else basis
        request.state.caller_key_present = False
        return client

    async def _identify_account_key(self, request: Request, key: str) -> Client:
        disabled = HTTPException(401, "User accounts are not enabled on this router")
        # A disabled router refuses before any lookup, so it is not an oracle
        # for key validity and spends no verification work on account keys.
        if not self.store.config().accounts.enabled:
            raise disabled
        async with self.verification_slots:
            match = await asyncio.to_thread(self.store.account_key, key)
        # Key verification yields to configuration updates. Evaluate the master
        # switch and the level as they exist after that work, as the bearer
        # branch does for client keys.
        config = self.store.config()
        if not config.accounts.enabled:
            raise disabled
        if match is None:
            raise HTTPException(401, "Account key is invalid or revoked")
        account = self.store.account_snapshot(match["account_id"])
        if account is None or account["status"] != "active":
            raise HTTPException(403, "Account is suspended")
        level = level_for(config, account["level_id"])
        if level is None:
            raise HTTPException(403, "Account level is unavailable")
        request.state.identity_basis = "account_key"
        request.state.caller_key_present = True
        request.state.account_id = account["id"]
        request.state.key_id = match["key_id"]
        request.state.device_id = None
        request.state.principal_label = f"{account['name']} · {match['key_name']}"
        return derive_principal(account, level, self.store)

    async def _identify_device(self, request: Request, config, address) -> Client | None:
        """A pre-registered source address, only while both switches are on.

        Only the direct TCP peer participates; forwarding headers are never
        read. Any failed check falls through to the source and default policies
        rather than refusing, so a stale row never locks a host out. An
        unusable bearer header is deliberately ignored here: the clients this
        mode exists for send a placeholder key, and an ``mru_`` key has already
        been resolved or refused before this step runs.
        """
        settings = config.accounts
        if not (settings.enabled and settings.device_registration_enabled):
            return None
        host = str(getattr(address, "ipv4_mapped", None) or address)
        device = self.store.device_at(host)
        if device is None or not device["enabled"]:
            return None
        account = self.store.account_snapshot(device["account_id"])
        if account is None or account["status"] != "active":
            return None
        level = level_for(config, account["level_id"])
        if level is None:
            return None
        touched = self._device_touched.get(device["id"])
        now = time.monotonic()
        if touched is None or now - touched > 60:
            self._device_touched[device["id"]] = now
            await asyncio.to_thread(self.store.touch_device, device["id"])
        request.state.identity_basis = "registered_device"
        request.state.caller_key_present = True
        request.state.account_id = account["id"]
        request.state.key_id = None
        request.state.device_id = device["id"]
        request.state.principal_label = f"{account['name']} · {device['name']}"
        return derive_principal(account, level, self.store)

    async def login(self, request: Request):
        if not self.origin_allowed(request):
            raise HTTPException(403, "Open the router interface to sign in")
        self.login_limit.take(request.client.host if request.client else "unknown")
        body = await request.json()
        if (
            not isinstance(body, dict)
            or not isinstance(body.get("token"), str)
            or len(body["token"]) > 4096
        ):
            raise HTTPException(400, "Operator key is required")
        async with self.verification_slots:
            valid = await asyncio.to_thread(verify, self.admin_verifier, body["token"])
        if not valid:
            raise HTTPException(401, "Operator key is incorrect")
        self.store.complete_setup()
        return await self.new_session(
            request, {"ok": True}, remember=body.get("remember", True)
        )

    async def new_session(self, request: Request, body: dict, remember=True):
        old = hashlib.sha256(
            request.cookies.get("router_operator", "").encode()
        ).hexdigest()
        self.sessions.pop(old, None)
        await asyncio.to_thread(self.store.revoke_operator_session, old)
        if len(self.sessions) >= 128:
            evicted, _ = self.sessions.popitem(last=False)
            await asyncio.to_thread(self.store.revoke_operator_session, evicted)
        session = secrets.token_urlsafe(32)
        key = hashlib.sha256(session.encode()).hexdigest()
        lifetime = (
            self.store.config().security.session_hours * 3600 if remember else 3600
        )
        self.sessions[key] = time.time() + lifetime
        await asyncio.to_thread(
            self.store.save_operator_session, key, self.sessions[key]
        )
        response = JSONResponse(body)
        response.set_cookie(
            "router_operator",
            session,
            httponly=True,
            samesite="strict",
            secure=cookie_secure(request),
            max_age=lifetime,
        )
        return response

    async def rotate_key(self, request: Request):
        await self.require_operator(request, True)
        if os.environ.get("MODEL_ROUTER_ADMIN_TOKEN"):
            raise HTTPException(
                409,
                "The operator key is managed by MODEL_ROUTER_ADMIN_TOKEN; update that deployment setting to replace it",
            )
        self.store.complete_setup()
        token = secrets.token_urlsafe(32)
        verifier = await asyncio.to_thread(digest, token)
        await asyncio.to_thread(self.store.set_operator_verifier, verifier)
        self.admin_verifier = verifier
        self.operator_token_digest = None
        self.sessions.clear()
        await asyncio.to_thread(self.store.clear_operator_sessions)
        (self.store.directory / "operator-bootstrap.key").unlink(missing_ok=True)
        return await self.new_session(request, {"key": token})

    async def logout(self, request: Request):
        await self.require_operator(request, True)
        session = request.cookies.get("router_operator", "")
        key = hashlib.sha256(session.encode()).hexdigest()
        self.sessions.pop(key, None)
        await asyncio.to_thread(self.store.revoke_operator_session, key)
        response = JSONResponse({"ok": True})
        response.delete_cookie("router_operator")
        return response
