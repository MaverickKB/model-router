"""Turn recorded token counts into readable usage and charge reports.

Nothing in this module gates a request. It only reads the ledgers the proxy
writes (principal_usage, caller_usage, model_usage, key_usage) and applies the
operator's price table so limits and bills can be set from real numbers.
"""

from __future__ import annotations

from fnmatch import fnmatchcase

from .accounts.limits import REPORTING_WINDOW_SECONDS, window_start
from .accounts.principal import level_for
from .schema import Configuration, ModelPrice
from .store import Store

RANGE_NAMES = ("day", "week", "month", "all_time")


def price_for(config: Configuration, model: str) -> ModelPrice | None:
    """An exact model match wins; otherwise the first matching pattern."""
    for price in config.pricing:
        if price.model_pattern == model:
            return price
    for price in config.pricing:
        if fnmatchcase(model, price.model_pattern):
            return price
    return None


def charge_for(totals: dict, price: ModelPrice) -> dict:
    """One window's token totals priced at one model's rates."""
    prompt_cost = totals["prompt_tokens"] / 1_000_000 * price.prompt_per_million
    completion_cost = (
        totals["completion_tokens"] / 1_000_000 * price.completion_per_million
    )
    # Estimated tokens are not split into prompt and completion by the meter,
    # so they are priced at the completion rate and reported separately.
    estimated_cost = (
        totals["estimated_tokens"] / 1_000_000 * price.completion_per_million
    )
    return {
        "prompt_cost": round(prompt_cost, 6),
        "completion_cost": round(completion_cost, 6),
        "estimated_cost": round(estimated_cost, 6),
        "total_cost": round(prompt_cost + completion_cost + estimated_cost, 6),
        "currency": price.currency,
    }


def empty_charge(currency: str = "") -> dict:
    return {
        "prompt_cost": 0.0,
        "completion_cost": 0.0,
        "estimated_cost": 0.0,
        "total_cost": 0.0,
        "currency": currency,
        "priced_tokens": 0,
        "unpriced_tokens": 0,
    }


def model_charges(config: Configuration, models: list[dict]) -> dict:
    """Sum a model breakdown into a charge per range.

    A model without a matching price still contributes tokens; it is counted
    in unpriced_tokens so a total never silently drops real usage.
    """
    currency = config.pricing[0].currency if config.pricing else ""
    result = empty_charge(currency)
    for name in RANGE_NAMES:
        result[name] = 0.0
    for entry in models:
        price = price_for(config, entry["model"])
        totals = entry["all_time"]
        if price is None:
            result["unpriced_tokens"] += totals["total_tokens"]
            continue
        result["priced_tokens"] += totals["total_tokens"]
        for name in RANGE_NAMES:
            result[name] += charge_for(entry[name], price)["total_cost"]
    for name in RANGE_NAMES:
        result[name] = round(result[name], 6)
    return result


def add_ranges(left: dict, right: dict) -> dict:
    return {
        name: Store._add_usage_totals(left[name], right[name]) for name in RANGE_NAMES
    }


def caller_models(store: Store, now: float, source_key: str) -> list[dict]:
    return store.model_usage_ranges(now, source_key=source_key)


def caller_report(store: Store, config: Configuration, now: float) -> dict:
    """Every caller source with token ranges, its model split and charge."""
    usage = store.caller_usage_ranges(now)
    overall = {name: Store._empty_usage_totals() for name in RANGE_NAMES}
    callers = []
    for entry in usage["callers"]:
        models = caller_models(store, now, entry["source_key"])
        charge = model_charges(config, models)
        callers.append({**entry, "models": models, "charge": charge})
        for name in RANGE_NAMES:
            overall[name] = Store._add_usage_totals(overall[name], entry[name])
    total_models = store.model_usage_ranges(now)
    return {
        "generated_at": now,
        "accounting_since": usage["accounting_since"],
        "currency": config.pricing[0].currency if config.pricing else "",
        "totals": overall,
        "charge": model_charges(config, total_models),
        "models": total_models,
        "callers": callers,
    }


def account_report(store: Store, config: Configuration, account: dict,
                   now: float, limits=None) -> dict:
    """One account's usage history, per-key split and charge."""
    principal = "account:" + account["id"]
    ranges = store.account_usage_ranges(account["id"], now)
    models = store.model_usage_ranges(now, principal=principal)
    charge = model_charges(config, models)
    level = level_for(config, account["level_id"])
    key_names = {key["id"]: key["name"] for key in store.account_keys(account["id"])}
    keys = []
    for entry in store.key_usage_ranges(account["id"], now):
        keys.append({
            "key_id": entry["key_id"],
            "name": key_names.get(entry["key_id"], entry["key_id"]),
            "ranges": {name: entry[name] for name in RANGE_NAMES},
        })
    return {
        "account_id": account["id"],
        "username": account["username"],
        "name": account["name"],
        "status": account["status"],
        "level_id": account["level_id"],
        "level_name": level.name if level else "",
        "budget": level.token_budget.model_dump() if level and level.token_budget else None,
        "max_concurrency": level.max_concurrency if level else None,
        "live": limits.snapshot(account["id"], level, now) if limits and level else None,
        "ranges": ranges,
        "models": models,
        "charge": charge,
        "keys": keys,
    }


def portal_usage(store: Store, config: Configuration, account: dict,
                 now: float, limits=None) -> dict:
    """What a signed-in account holder may see about their own spend."""
    report = account_report(store, config, account, now, limits)
    return {
        "generated_at": now,
        "ranges": report["ranges"],
        "models": report["models"],
        "charge": report["charge"],
        "budget": report["budget"],
        "live": report["live"],
        "keys": report["keys"],
        "currency": report["charge"]["currency"],
    }


def principal_usage_report(store: Store, config: Configuration, principal: dict,
                           now: float) -> dict:
    """A caller's own usage, resolved from its request identity."""
    name = principal["principal"]
    ranges = store.principal_usage_ranges(name, now)
    models = store.model_usage_ranges(now, principal=name)
    return {
        "generated_at": now,
        "principal": {
            "id": name,
            "kind": principal["kind"],
            "label": principal["label"],
            "login": principal["login"],
            "source_address": principal["source_address"],
        },
        "ranges": ranges,
        "models": models,
        "charge": model_charges(config, models),
    }


def window_bounds(now: float) -> dict:
    """The same day/week/month boundaries the ledgers use."""
    day_start = window_start(now, REPORTING_WINDOW_SECONDS)
    return {
        "day": day_start,
        "week": day_start - 6 * REPORTING_WINDOW_SECONDS,
        "month": day_start - 29 * REPORTING_WINDOW_SECONDS,
    }
