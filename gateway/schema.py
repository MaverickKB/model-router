from __future__ import annotations

import ipaddress
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    field_validator,
    model_validator,
)

from .adapters import CATALOG_ADAPTERS


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NamedRecord(Record):
    id: str = Field(default_factory=lambda: uuid4().hex)
    name: str = Field(min_length=1, max_length=100)

    @field_validator("id")
    @classmethod
    def opaque_identifier(cls, value: str) -> str:
        UUID(value)
        return value

    @field_validator("name")
    @classmethod
    def readable_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Choose a nonempty name")
        return value


def identifier() -> str:
    return uuid4().hex


class ModelSettings(Record):
    """Operator metadata about a model the host actually advertises.

    The host catalog and engine model patterns determine routability.
    A separate model switch could contradict those live observations.
    """

    capabilities: list[str] = Field(default_factory=lambda: ["text", "streaming"])
    context_length: int | None = Field(default=None, ge=1)


class NativeOwnerSettings(Record):
    expected_fingerprint: str = Field(pattern=r"^[0-9a-f]{64}$")
    expected_binary_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    owner_unit: str = Field(pattern=r"^[A-Za-z0-9@_.-]{1,100}\.service$")
    max_input_tokens: int = Field(default=2048, ge=1, le=2048)
    producer_credential_path: str | None = None

    @field_validator("producer_credential_path")
    @classmethod
    def private_path(cls, value):
        if value is not None and (not Path(value).is_absolute() or ".." in Path(value).parts or "\x00" in value):
            raise ValueError("Producer credential must be an absolute private file path")
        return value


class WatchdogSettings(Record):
    """Runaway-output guard for the OpenAI chat stream relay.

    Only the stream relay observes these; the websocket voice path and the
    systemone path never enter that relay.
    """

    enabled: bool = True
    repeat_window: int = Field(default=8, ge=2, le=64)
    max_reasoning_bytes_without_answer: int = Field(
        default=128 * 1024, ge=1024, le=16 * 1024 * 1024
    )
    first_token_timeout_seconds: float = Field(default=300, ge=1, le=3600)
    no_progress_timeout_seconds: float = Field(default=120, ge=1, le=3600)


class Engine(NamedRecord):
    id: str = Field(default_factory=identifier)
    name: str = Field(min_length=1, max_length=100)
    base_url: str
    aliases: list[str] = Field(default_factory=list)
    kind: Literal["local", "cloud"] = "local"
    protocol: Literal["openai", "systemone", "xai_tts", "jevos_native"] = "openai"
    catalog_protocol: str = "openai"
    native_owner: NativeOwnerSettings | None = None
    # Discovery may suggest a host-derived label. Operators keep ownership of
    # manually edited names, so later scans cannot overwrite them.
    name_source: Literal["operator", "discovered"] = "operator"

    @field_validator("catalog_protocol")
    @classmethod
    def installed_catalog_adapter(cls, value: str) -> str:
        if value not in CATALOG_ADAPTERS:
            raise ValueError("Catalog adapter is not installed")
        return value

    enabled: bool = True
    draining: bool = False
    source: str = "manual"
    tags: list[str] = Field(default_factory=list)
    members: list[str] = Field(default_factory=list)
    capabilities: list[str] = Field(default_factory=lambda: ["text", "streaming"])
    model_settings: dict[str, ModelSettings] = Field(default_factory=dict)
    value_mappings: dict[str, dict[str, str]] = Field(default_factory=dict)
    model_patterns: list[str] = Field(default_factory=lambda: ["*"])
    unsupported_parameters: list[str] = Field(default_factory=list)

    timeout_seconds: float = Field(default=300, ge=1, le=3600)
    max_inflight: int = Field(default=32, ge=1, le=10000)
    foreground_reserved_slots: int = Field(default=0, ge=0, le=10000)
    max_response_bytes: int = Field(
        default=8 * 1024 * 1024, ge=1024, le=512 * 1024 * 1024
    )
    failure_cooldown_seconds: float = Field(default=15, ge=0, le=300)
    rate_limit_cooldown_seconds: float = Field(default=5, ge=0, le=300)
    watchdog: WatchdogSettings = Field(default_factory=WatchdogSettings)
    queue_timeout_seconds: float = Field(default=120, ge=1, le=3600)
    fixed_catalog: bool = False
    resale_agreement: str = Field(default="", max_length=2048)
    resale_models: list[str] = Field(default_factory=list)
    credential_type: Literal["static", "xai_oauth", "codex_oauth"] = "static"

    @model_validator(mode="after")
    def catalog_and_resale(self):
        if self.fixed_catalog:
            if self.kind != "local" or self.protocol != "openai" or not self.model_settings:
                raise ValueError("Choose a local OpenAI-compatible engine and declare its media models")
            for name, settings in self.model_settings.items():
                media = {"speech", "transcription", "image_generation"}
                if not name.strip() or not settings.capabilities or set(settings.capabilities) - media:
                    raise ValueError("Each fixed model needs a name and a media capability")
        if self.resale_models or self.resale_agreement:
            if self.kind != "cloud" or self.credential_type != "static" or self.protocol != "openai":
                raise ValueError("Resale needs a cloud API engine with a static API key")
            terms = urlsplit(self.resale_agreement)
            if terms.scheme != "https" or not terms.hostname or terms.username or terms.password or terms.query:
                raise ValueError("Enter an HTTPS agreement reference without credentials or query parameters")
            for name in self.resale_models:
                if not name.strip() or any(char in name for char in "*?[]"):
                    raise ValueError("Approve exact model IDs for resale")
        return self

    @model_validator(mode="after")
    def foreground_reservation_fits_capacity(self):
        if self.foreground_reserved_slots > self.max_inflight:
            raise ValueError("foreground_reserved_slots must not exceed max_inflight")
        return self

    @model_validator(mode="after")
    def cloud_selection_is_explicit(self):
        if self.kind == "cloud" and "model_patterns" not in self.model_fields_set:
            self.model_patterns = []
        return self

    @model_validator(mode="after")
    def systemone_transport_matches_catalog(self):
        if self.protocol == "systemone":
            self.catalog_protocol = "systemone"
        elif self.catalog_protocol == "systemone":
            self.protocol = "systemone"
        return self

    @model_validator(mode="after")
    def pure_speech_transport(self):
        if self.protocol == "xai_tts" or self.catalog_protocol == "xai_tts":
            if self.kind != "cloud" or self.credential_type != "static" or self.base_url != "https://api.x.ai/v1":
                raise ValueError("xAI TTS requires the exact cloud endpoint and static protected credentials")
            self.protocol = self.catalog_protocol = "xai_tts"
            self.capabilities = ["speech", "streaming"]
            if any(set(v.capabilities) - {"speech", "streaming"} for v in self.model_settings.values()):
                raise ValueError("Speech model overrides cannot advertise chat capabilities")
        return self

    @model_validator(mode="after")
    def native_decision_transport(self):
        if self.protocol == "jevos_native" or self.catalog_protocol == "jevos_native":
            self.protocol = self.catalog_protocol = "jevos_native"
            url = urlsplit(self.base_url)
            try:
                local = ipaddress.ip_address(url.hostname).is_loopback
            except ValueError:
                local = False
            if (self.kind != "local" or url.scheme != "http" or not local or not url.port
                    or url.path or self.aliases or self.native_owner is None
                    or self.max_inflight != 1 or self.timeout_seconds > 10
                    or self.max_response_bytes > 4096 or self.value_mappings
                    or self.credential_type != "static"
                    or any(set(v.capabilities) != {"decision"} for v in self.model_settings.values())):
                raise ValueError("Native JevOS requires one bounded private local owner")
            self.capabilities = ["decision"]
        elif self.native_owner is not None:
            raise ValueError("Native owner settings require native transport")
        return self

    @field_validator("value_mappings")
    @classmethod
    def preserve_request_structure(cls, value):
        structural = {
            "model",
            "messages",
            "prompt",
            "tools",
            "tool_choice",
            "stream",
            "functions",
            "function_call",
            "input",
        }
        if set(value) & structural:
            raise ValueError(
                "Translations may change option values, not model identity or request structure"
            )
        return value

    @field_validator("base_url")
    @classmethod
    def validate_url(cls, value: str) -> str:
        url = urlsplit(value)
        if (
            url.scheme not in {"http", "https"}
            or not url.hostname
            or url.username
            or url.password
            or url.query
            or url.fragment
        ):
            raise ValueError(
                "Use an http(s) endpoint without credentials, query, or fragment"
            )
        path = url.path.rstrip("/")
        return f"{url.scheme}://{url.netloc}{path}"

    @classmethod
    def validate_connection_url(cls, value: str) -> None:
        # Stored configurations may contain endpoints accepted by earlier
        # versions. Validate connection ports when an endpoint is changed,
        # while allowing an unchanged invalid endpoint to be repaired in place.
        try:
            port = urlsplit(cls.validate_url(value)).port
            if port == 0:
                raise ValueError
        except ValueError:
            raise ValueError(
                "Use an endpoint with a valid TCP port (1-65535)"
            ) from None

    @field_validator("aliases")
    @classmethod
    def alias_urls(cls, values: list[str]) -> list[str]:
        return list(dict.fromkeys(cls.validate_url(value) for value in values))

    @model_validator(mode="after")
    def preferred_is_not_an_alias(self):
        self.aliases = [url for url in self.aliases if url != self.base_url]
        return self

    @property
    def endpoint_urls(self) -> list[str]:
        return [self.base_url, *self.aliases]


class Selector(Record):
    kind: Literal["local", "cloud", "any"] = "local"
    engine_ids: list[str] = Field(default_factory=list)
    hosts: list[str] = Field(default_factory=list)
    model_patterns: list[str] = Field(default_factory=lambda: ["*"])
    tags: list[str] = Field(default_factory=list)

    @field_validator("hosts")
    @classmethod
    def serving_hosts(cls, values):
        result = []
        for value in values:
            value = value.strip().lower().rstrip(".")
            if not value or any(char.isspace() or char in "/@?#" for char in value):
                raise ValueError("Use individual serving hostnames or IP addresses")
            if value not in result:
                result.append(value)
        return result

    @model_validator(mode="after")
    def host_selection_is_local(self):
        if self.hosts and self.kind != "local":
            raise ValueError("Automatic host discovery requires local engines")
        return self


class Route(NamedRecord):
    id: str = Field(default_factory=identifier)
    name: str = Field(
        min_length=1, max_length=100, pattern=r"^[A-Za-z0-9][A-Za-z0-9._/-]*$"
    )
    purpose: str = Field(default="", max_length=500)
    enabled: bool = True
    primary: Selector = Field(default_factory=Selector)
    fallback: Selector | None = None
    strategy: Literal["ordered", "least_busy", "task_load"] = "least_busy"
    # Access is a property of the advertised route.  It applies equally to
    # local and cloud engines, and is deliberately independent of the global
    # operator/session settings below.
    require_caller_key: bool = False
    internal_free_only: bool = False
    hide_served_model: bool = False
    defaults: dict = Field(default_factory=dict)
    # None keeps recovery open until the caller disconnects. Zero disables it.
    recovery_seconds: float | None = Field(default=0, ge=0, le=3600)

    @field_validator("defaults")
    @classmethod
    def safe_defaults(cls, value: dict) -> dict:
        allowed = {
            "temperature",
            "top_p",
            "max_tokens",
            "max_completion_tokens",
            "reasoning_effort",
            "chat_template_kwargs",
        }
        if set(value) - allowed:
            raise ValueError(
                "Route defaults may contain sampling and reasoning options only"
            )
        return value


class Client(NamedRecord):
    # Connection evidence lives on this request's copy only.
    _internal_peer: bool = PrivateAttr(default=False)
    _billing_terms: tuple[str, str] | None = PrivateAttr(default=None)
    _needs_plan: bool = PrivateAttr(default=False)

    id: str = Field(default_factory=identifier)
    name: str = Field(min_length=1, max_length=100)
    kind: Literal["shared", "agent", "machine", "person", "service"] | None = None
    enabled: bool = True
    route_names: list[str] = Field(default_factory=lambda: ["auto"])
    engine_ids: list[str] = Field(default_factory=list)
    model_patterns: list[str] = Field(default_factory=lambda: ["*"])
    allow_cloud: bool = False
    allow_direct_models: bool = False
    allow_network_auth: bool = False
    source_networks: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def service_requires_key(self):
        if self.kind == "service" and self.allow_network_auth:
            raise ValueError("Service clients require a dedicated caller key")
        return self

    @field_validator("source_networks")
    @classmethod
    def usable_source_networks(cls, values):
        """Keep only parsable CIDR strings, and never turn a bad list into open access.

        These values are matched against every unkeyed connection, so historic
        configurations with a stray bad entry keep working and that entry is
        dropped. A non-empty list where every entry is unusable would otherwise
        become an empty list, which reads as unrestricted; reject it on load
        instead so the failure stays closed.
        """
        result = []
        for value in values:
            if not isinstance(value, str):
                continue
            text = value.strip()
            try:
                ipaddress.ip_network(text, strict=False)
            except ValueError:
                continue
            if text not in result:
                result.append(text)
        if values and not result:
            raise ValueError(
                "source_networks contains no usable network; "
                "remove or fix the invalid entries"
            )
        return result


class TokenBudget(Record):
    max_tokens: int = Field(ge=1, le=10_000_000_000)
    window_seconds: int = Field(ge=60, le=30 * 86400)


MediaOperation = Literal["speech", "transcription", "image_generation"]


class ModelPrice(Record):
    """Rates for usage estimates and opt-in monetary account plans."""

    media_fees: dict[MediaOperation, Annotated[float, Field(gt=0, allow_inf_nan=False)]] = Field(default_factory=dict)
    media_tokens: dict[MediaOperation, Annotated[int, Field(gt=0)]] = Field(default_factory=dict)
    model_pattern: str = Field(min_length=1, max_length=200)
    prompt_per_million: float = Field(ge=0)
    completion_per_million: float = Field(ge=0)
    currency: str = Field(default="USD", min_length=3, max_length=8)

    @field_validator("model_pattern")
    @classmethod
    def nonempty(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Choose a model name or pattern")
        return value

    @field_validator("currency")
    @classmethod
    def upper(cls, value: str) -> str:
        return value.strip().upper()


class AccountLevel(NamedRecord):
    id: str = Field(default_factory=identifier)
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    # Same names and defaults as Client, so a principal derived from a level
    # is a field copy rather than a translation.
    route_names: list[str] = Field(default_factory=lambda: ["auto"])
    engine_ids: list[str] = Field(default_factory=list)
    model_patterns: list[str] = Field(default_factory=lambda: ["*"])
    allow_cloud: bool = False
    allow_direct_models: bool = False
    closed_to_new: bool = False
    access_type: Literal["standard", "paid", "vip"] = "standard"
    price_percent: int = Field(default=100, ge=1, le=10000)
    # None means unlimited.
    token_budget: TokenBudget | None = None
    max_concurrency: int | None = Field(default=None, ge=1, le=10000)

    @model_validator(mode="after")
    def unlimited_vip(self):
        if self.access_type == "vip" and (self.token_budget or self.max_concurrency):
            raise ValueError("Remove budget and concurrency limits before choosing VIP")
        return self


class AccountsSettings(Record):
    enabled: bool = False
    # Inert unless enabled is also true.
    device_registration_enabled: bool = False
    session_hours: int = Field(default=168, ge=1, le=720)


class Discovery(Record):
    enabled: bool = False
    targets: list[str] = Field(default_factory=list)
    interval_seconds: int = Field(default=60, ge=5, le=3600)
    refresh_seconds: int = Field(default=10, ge=2, le=300)
    stale_seconds: int = Field(default=35, ge=5, le=3600)
    port_range: str = "8000-8100"
    scanner: Literal["connect", "nmap"] = "connect"
    inspect_all_open_ports: bool = False
    http_ports: list[Annotated[int, Field(ge=1, le=65535)]] = Field(
        default_factory=lambda: [11434, 8888, 8000]
    )
    include_loopback: bool = False
    max_addresses: int = Field(default=4096, ge=1)
    network_interval_seconds: int = Field(default=1800, ge=60, le=86400)
    packets_per_second: int = Field(default=1500, ge=10, le=10000)
    auto_register: bool = False
    mdns: bool = False
    # How long a source stays visible after its last request, and the hard
    # ceiling on stored caller rows. Both were literals in store.py, so the
    # caller view was governed by values no operator could see or change.
    # Defaults reproduce the old behaviour exactly: nothing changes until an
    # operator edits them.
    caller_retention_days: int = Field(default=7, ge=1, le=365)
    caller_row_limit: int = Field(default=1000, ge=10, le=100000)
    ignored_urls: list[str] = Field(default_factory=list)

    @field_validator("port_range")
    @classmethod
    def valid_range(cls, value: str) -> str:
        for part in value.split(","):
            ends = part.split("-")
            if len(ends) > 2 or any(
                not e.isdigit() or not 1 <= int(e) <= 65535 for e in ends
            ):
                raise ValueError(
                    "Use TCP ports or ascending ranges between 1 and 65535"
                )
            if int(ends[0]) > int(ends[-1]):
                raise ValueError("Port ranges must be ascending")
        return value


class Updates(Record):
    check_enabled: bool = True
    repository: str = "MaverickKB/model-router"

    @field_validator("repository")
    @classmethod
    def github_repository(cls, value: str) -> str:
        parts = value.strip().split("/")
        if len(parts) != 2 or not all(parts):
            raise ValueError("Repository must be owner/name")
        return f"{parts[0]}/{parts[1]}"


class Security(Record):
    operator_auth_enabled: bool = False
    # Kept for pre-v4 config migration. New authorization decisions are made
    # by Route.require_caller_key, never by this global compatibility field.
    client_auth_enabled: bool = True
    operator_networks: list[str] = Field(
        default_factory=lambda: ["127.0.0.1/32", "::1/128"]
    )
    anonymous_client_id: str | None = None
    session_hours: int = Field(default=168, ge=1, le=720)

    @field_validator("operator_networks")
    @classmethod
    def valid_networks(cls, values: list[str]) -> list[str]:
        return [str(ipaddress.ip_network(value, strict=False)) for value in values]


class Configuration(Record):
    schema_version: Literal[5] = 5
    # Installation provenance for Settings copy; never changes access or routing.
    upgraded_from_schema: int | None = Field(default=None, ge=0, lt=5)
    security: Security = Field(default_factory=Security)
    revision: int = 0
    engines: list[Engine] = Field(default_factory=list)
    routes: list[Route] = Field(
        default_factory=lambda: [
            Route(name="auto", purpose="Use an available local model")
        ]
    )
    clients: list[Client] = Field(default_factory=list)
    discovery: Discovery = Field(default_factory=Discovery)
    accounts: AccountsSettings = Field(default_factory=AccountsSettings)
    account_levels: list[AccountLevel] = Field(default_factory=list)
    # Reporting only. An empty list means tokens are shown without a charge.
    pricing: list[ModelPrice] = Field(default_factory=list)
    updates: Updates = Field(default_factory=Updates)

    def validate_endpoint_changes(self, previous: Configuration) -> None:
        previous_engines = {engine.id: engine for engine in previous.engines}
        for engine in self.engines:
            old = previous_engines.get(engine.id)
            if old and engine.resale_models and (
                engine.endpoint_urls != old.endpoint_urls
                or engine.credential_type != old.credential_type
            ):
                raise ValueError("Clear resale approval before changing provider or credentials")
            changed = set(engine.endpoint_urls) - set(old.endpoint_urls if old else [])
            if old is None or engine.base_url != old.base_url:
                changed.add(engine.base_url)
            for url in changed:
                Engine.validate_connection_url(url)

    @model_validator(mode="after")
    def single_currency(self):
        currencies = {price.currency for price in self.pricing}
        if len(currencies) > 1:
            raise ValueError("All prices must use one currency")
        return self

    @model_validator(mode="after")
    def unique_records(self):
        for records in [self.engines, self.routes, self.clients, self.account_levels]:
            if len({r.id for r in records}) != len(records):
                raise ValueError("Record IDs must be unique")
        if len({level.name.casefold() for level in self.account_levels}) != len(
            self.account_levels
        ):
            raise ValueError("Level names must be unique")
        for client in self.clients:
            if client.kind == "service" and client.id == self.security.anonymous_client_id:
                raise ValueError("A service client cannot provide shared access")
        if self.security.anonymous_client_id and not any(
            c.id == self.security.anonymous_client_id for c in self.clients
        ):
            raise ValueError(
                "Choose an existing client for shared access before removing its current policy"
            )
        if len({r.name for r in self.routes}) != len(self.routes):
            raise ValueError("Route names must be unique")
        urls = [url for engine in self.engines for url in engine.endpoint_urls]
        if len(set(urls)) != len(urls):
            raise ValueError(
                "An endpoint URL already belongs to another engine. Merge the engines explicitly."
            )
        return self
