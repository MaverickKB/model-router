from __future__ import annotations

from fnmatch import fnmatchcase
from urllib.parse import urlsplit

from .contracts import Candidate, Decision, EngineView, ModelView, Rejection
from .schema import Client, Configuration, Route, Selector


def matches(value: str, patterns: list[str]) -> bool:
    return any(fnmatchcase(value, pattern) for pattern in patterns)


def route_requires_caller_key(route: Route) -> bool:
    """Return the saved route gate. Migration materializes all pre-v4 routes."""
    return route.require_caller_key


def requirements(payload: dict) -> set[str]:
    if "questions" in payload:
        return {"decision"}
    required = {"text"}
    if payload.get("stream"):
        required.add("streaming")
    if payload.get("tools") and payload.get("tool_choice") != "none":
        required.add("tools")
    for message in payload.get("messages", []):
        if (
            isinstance(message, dict)
            and isinstance(message.get("content"), list)
            and any(
                isinstance(part, dict)
                and part.get("type") in {"image_url", "input_image"}
                for part in message["content"]
            )
        ):
            required.add("vision")
    return required


def client_engine_reason(client: Client, engine: EngineView) -> str:
    if not client.enabled:
        return "Client is disabled"
    if engine["kind"] == "cloud" and not client.allow_cloud:
        return "Cloud access is not allowed for this client"
    if client.engine_ids and engine["id"] not in client.engine_ids:
        return "Engine is outside the client's allowlist"
    return ""


def client_reason(client: Client, engine: EngineView, model: ModelView) -> str:
    reason = client_engine_reason(client, engine)
    if reason:
        return reason
    if not matches(model["id"], client.model_patterns):
        return "Model is outside the client's allowlist"
    return ""


def selector_engine_reason(selector: Selector, engine: EngineView) -> str:
    if selector.kind != "any" and engine["kind"] != selector.kind:
        return f"This policy selects {selector.kind} engines"
    if selector.engine_ids and engine["id"] not in selector.engine_ids:
        return "Engine is outside this route's selection"
    if selector.hosts:
        addresses = [engine["base_url"], *engine.get("aliases", [])]
        matched = False
        for address in addresses:
            hostname = (urlsplit(address).hostname or "").lower().rstrip(".")
            if hostname in selector.hosts:
                matched = True
                break
        if not matched:
            return "Engine is outside this route's serving hosts"
    if selector.tags and not set(selector.tags).issubset(engine["tags"]):
        return "Engine does not have the required tags"
    return ""


def selector_reason(selector: Selector, engine: EngineView, model: ModelView) -> str:
    reason = selector_engine_reason(selector, engine)
    if reason:
        return reason
    if not matches(model["id"], selector.model_patterns):
        return "Model does not match this route"
    return ""


def private_routes(config, client):
    for route in config.routes:
        if route.enabled and route.hide_served_model and matches(route.name, client.route_names):
            yield route


def hidden_ids(config, engines, client):
    hidden = set()
    for route in private_routes(config, client):
        for selector in (route.primary, route.fallback):
            if selector is None:
                continue
            for engine in engines:
                if selector_engine_reason(selector, engine):
                    continue
                for model in engine["models"]:
                    if matches(model["id"], selector.model_patterns):
                        hidden.add(model["id"])
    return hidden


def missing_name_error(requested: str, *, route_only: bool = False) -> dict:
    subject = (
        "configured route" if route_only else "configured route or advertised model"
    )
    return {
        "status": 404,
        "error": f"No {subject} named {requested!r}. "
        "Use GET /v1/models to list the names available to this caller.",
        "error_type": "invalid_request_error",
        "error_code": "model_not_found",
    }


def decide(
    config: Configuration,
    engines: list[EngineView],
    client: Client,
    payload: dict,
    *,
    consider_capacity: bool = True,
    caller_key_present: bool = True,
    required_capabilities: set[str] | None = None,
) -> Decision:
    requested = str(payload.get("model", ""))
    route = next((r for r in config.routes if r.name == requested), None)
    known_exact_model = any(
        model["id"] == requested for engine in engines for model in engine["models"]
    )
    rejected: list[Rejection] = []
    candidates: list[Candidate] = []
    required = requirements(payload) if required_capabilities is None else set(required_capabilities)
    permission_blocked = False
    missing_capabilities: set[str] = set()
    other_blocker = False
    if not client.enabled:
        return {
            "candidates": [],
            "rejections": [],
            "error": "Client is disabled",
            "status": 403,
        }
    if route:
        if not route.enabled:
            return {
                "candidates": [],
                "rejections": [],
                "error": "Route is disabled",
                "status": 503,
            }
        if not matches(route.name, client.route_names):
            return {
                "candidates": [],
                "rejections": [],
                "error": "Route is outside the client's allowlist",
                "status": 403,
            }
        if route_requires_caller_key(route) and not caller_key_present:
            return {
                "candidates": [],
                "rejections": [],
                "error": "A caller key is required for this route",
                "status": 401,
            }
        tiers = [("primary", route.primary)] + (
            [("fallback", route.fallback)] if route.fallback else []
        )
    else:
        if requested in hidden_ids(config, engines, client):
            return {"candidates": [], "rejections": [], **missing_name_error(
                requested, route_only=not client.allow_direct_models
            )}
        if not client.allow_direct_models:
            if not known_exact_model:
                return {
                    "candidates": [],
                    "rejections": [],
                    **missing_name_error(requested, route_only=True),
                }
            return {
                "candidates": [],
                "rejections": [],
                "error": "This client may use its allowed routes only",
                "status": 403,
            }
        # A raw model name is exact, even when it contains glob characters.
        # Saved selector patterns apply to routes; the loop below checks IDs.
        tiers = [("primary", Selector(kind="any"))]
    strategy = route.strategy if route else "least_busy"
    engine_positions = {}
    for position, configured_engine in enumerate(config.engines):
        engine_positions[configured_engine.id] = position
    for tier, selector in tiers:
        for engine in engines:
            if engine["status"] != "available":
                # An unavailable permitted catalog may recover with a capable
                # model. Do not classify that uncertainty as a request error.
                if (
                    engine["enabled"]
                    and not client_engine_reason(client, engine)
                    and not selector_engine_reason(selector, engine)
                ):
                    other_blocker = True
                rejected.append(
                    {
                        "engine_id": engine["id"],
                        "engine": engine["name"],
                        "model": None,
                        "tier": tier,
                        "reason": f"Engine is {engine['status']}",
                    }
                )
                continue
            for model in engine["models"]:
                permission = client_reason(client, engine, model)
                selection = selector_reason(selector, engine, model)
                if permission and not selection and (route or model["id"] == requested):
                    permission_blocked = True
                reason = permission or selection
                if not model.get("enabled", True):
                    # Discovery derives this bit from the host, never from an
                    # operator flag. Name which of the two causes it was.
                    if matches(model["id"], engine["model_patterns"]):
                        reason = "Host reports this model unavailable"
                    else:
                        reason = "Model is outside this engine's model patterns"
                if not route and model["id"] != requested:
                    reason = "Direct model requests require an exact model ID"
                if not reason and not required.issubset(model["capabilities"]):
                    missing_capabilities.update(required - set(model["capabilities"]))
                    reason = "Missing capability: " + ", ".join(
                        sorted(required - set(model["capabilities"]))
                    )
                unsupported = set(payload) & set(engine["unsupported_parameters"])
                if not reason and unsupported:
                    other_blocker = True
                    reason = (
                        "Engine does not support the client's explicit option: "
                        + ", ".join(sorted(unsupported))
                    )
                if (
                    not reason
                    and consider_capacity
                    and engine["inflight"] >= engine["max_inflight"]
                ):
                    other_blocker = True
                    reason = "Engine concurrency limit reached"
                if reason:
                    rejected.append(
                        {
                            "engine_id": engine["id"],
                            "engine": engine["name"],
                            "model": model["id"],
                            "tier": tier,
                            "reason": reason,
                        }
                    )
                else:
                    selector_position = 0
                    if engine["id"] in selector.engine_ids:
                        selector_position = selector.engine_ids.index(engine["id"])
                    order = selector_position
                    if strategy == "ordered" and not selector.engine_ids:
                        order = engine_positions.get(engine["id"], len(engine_positions))
                    candidates.append(
                        {
                            "engine_id": engine["id"],
                            "engine": engine["name"],
                            "model": model["id"],
                            "kind": engine["kind"],
                            # An engine that reports residency says which of its
                            # advertised models is actually serving. Engines that
                            # do not report it stay unknown and are not penalised.
                            "loaded": model.get("loaded", True),
                            "tier": tier,
                            "order": order,
                            "load": engine["inflight"] / engine["max_inflight"],
                            "skipped_defaults": sorted(
                                set(route.defaults if route else {})
                                & set(engine["unsupported_parameters"])
                            ),
                            "reason": f"{tier.capitalize()} policy matched; client permissions and required capabilities passed",
                        }
                    )
    candidates.sort(
        key=lambda c: (
            c["tier"] == "fallback",
            c["order"] if strategy == "ordered" else c["load"],
            c["order"],
            c["engine_id"],
            # Same engine, same tier, same load: prefer the model the engine
            # reports as resident over one it merely advertises.
            not c["loaded"],
            c["model"],
        )
    )
    unique = []
    seen = set()
    for candidate in candidates:
        key = candidate["engine_id"], candidate["model"]
        if key not in seen:
            seen.add(key)
            unique.append(candidate)
    failure: dict = {}
    if not unique:
        permission_refusal_applies = True
        if route:
            permission_refusal_applies = not other_blocker and not missing_capabilities
        if permission_blocked and permission_refusal_applies:
            failure = {
                "status": 403,
                "error": "Client permissions exclude the matching models",
            }
        elif not route and not known_exact_model and not other_blocker:
            failure = missing_name_error(requested)
        elif missing_capabilities and not other_blocker:
            # Only requirements of this request enter the public error. Engine
            # and model identities remain in operator-only rejection details.
            failure = {
                "status": 400,
                "error": "No permitted destination is configured for the required capabilities: "
                + ", ".join(sorted(missing_capabilities))
                + ". Check the engine capability settings.",
                "error_type": "invalid_request_error",
                "error_code": "unsupported_capability",
            }
    return {
        "route": route.name if route else requested,
        "client": client.name,
        "required_capabilities": sorted(required),
        "candidates": unique,
        "rejections": rejected,
        "defaults": route.defaults if route else {},
        "revision": config.revision,
        **failure,
    }


def apply_defaults(payload: dict, defaults: dict) -> dict:
    result = dict(payload)
    for key, value in defaults.items():
        if (
            key == "chat_template_kwargs"
            and isinstance(value, dict)
            and isinstance(result.get(key, {}), dict)
        ):
            result[key] = {**value, **result.get(key, {})}
        else:
            result.setdefault(key, value)
    return result
