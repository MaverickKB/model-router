from __future__ import annotations

import re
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
        if not isinstance(message, dict) or not isinstance(message.get("content"), list):
            continue
        for part in message["content"]:
            if not isinstance(part, dict):
                continue
            if part.get("type") in ("image_url", "input_image"):
                required.add("vision")
            if part.get("type") in ("video_url", "input_video"):
                required.add("video")
    return required


def preferred_skill(payload: dict) -> str:
    """Infer a preference from the latest user task. Never widen permissions."""
    if payload.get("reasoning_effort") in ("medium", "high", "xhigh", "max"):
        return "reasoning"
    for message in reversed(payload.get("messages", [])):
        if not isinstance(message, dict) or message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, list):
            content = " ".join(
                part["text"] for part in content
                if isinstance(part, dict) and isinstance(part.get("text"), str)
            )
        if not isinstance(content, str):
            return ""
        text = content[:8192].lower()
        if "```" in text or re.search(r"\b(debug|refactor|implement|code|programming|traceback|sql|typescript|python)\b", text):
            return "coding"
        if re.search(r"\b(prove|derive|solve|analyze|analyse|compare|reasoning|calculate)\b", text):
            return "reasoning"
        break
    return ""


def billing_error(config, client, model_id, required):
    if client._billing_terms is None:
        return ""
    from .accounts.billing import media_price
    from .usage_report import price_for

    unit, currency = client._billing_terms
    price = price_for(config, model_id)
    if unit == "money" and (not price or price.currency != currency):
        return "No matching price in the account currency."
    for operation in required.intersection({"speech", "transcription", "image_generation"}):
        if media_price(price, unit, operation) is None:
            return "No per-call price for this operation."
    return ""


def client_engine_reason(client: Client, engine: EngineView) -> str:
    if not client.enabled:
        return "Client is disabled"
    if client._needs_plan:
        return "This level requires a billing plan"
    if client._billing_terms:
        if engine.get("credential_type") != "static":
            return "Billed requests cannot use personal credentials"
        if engine["kind"] == "cloud" and not (
            engine.get("has_credential")
            and engine.get("resale_agreement")
            and engine.get("protocol") == "openai"
        ):
            return "Billed cloud access requires an API key and resale approval"
    if engine["kind"] == "cloud" and not client.allow_cloud:
        return "Cloud access is not allowed for this client"
    if client.engine_ids and engine["id"] not in client.engine_ids:
        return "Engine is outside the client's allowlist"
    return ""


def client_reason(client: Client, engine: EngineView, model: ModelView) -> str:
    reason = client_engine_reason(client, engine)
    if reason:
        return reason
    if client._billing_terms and engine["kind"] == "cloud":
        if model["id"] not in engine.get("resale_models", []):
            return "This model has no resale approval"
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
    if client._needs_plan:
        return {"candidates": [], "rejections": [], "status": 403,
                "error": "This level requires a billing plan"}
    if route:
        if route.internal_free_only and not caller_key_present and not client._internal_peer:
            return {"candidates": [], "rejections": [], "status": 403,
                    "error": "Free access requires a direct internal connection"}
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
    skill = preferred_skill(payload) if strategy == "task_load" else ""
    scores = {}
    price_failure = ""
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
                if not reason and client._billing_terms:
                    reason = billing_error(config, client, model["id"], required)
                    if reason:
                        price_failure = reason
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
                    load = engine["inflight"] / engine["max_inflight"]
                    score = load
                    reason = f"{tier.capitalize()} policy matched; client permissions and required capabilities passed"
                    if strategy == "task_load":
                        if skill and skill in model["capabilities"]:
                            score -= 0.5
                            reason += f". Preferred for {skill}"
                        if not model.get("loaded", True):
                            score += 0.25
                        reason += f". Load {load:.0%}"
                    scores[engine["id"], model["id"]] = score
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
                            "load": load,
                            "skipped_defaults": sorted(
                                set(route.defaults if route else {})
                                & set(engine["unsupported_parameters"])
                            ),
                            "reason": reason,
                        }
                    )
    candidates.sort(
        key=lambda c: (
            c["tier"] == "fallback",
            c["order"] if strategy == "ordered" else scores[c["engine_id"], c["model"]],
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
        if price_failure and not other_blocker:
            failure = {"status": 429, "error": price_failure, "error_type": "billing_limit"}
        elif permission_blocked and permission_refusal_applies:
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
