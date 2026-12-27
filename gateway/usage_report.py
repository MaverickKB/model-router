"""Turn recorded token counts into readable usage and charge reports.

Nothing in this module gates a request. It only reads the ledgers the proxy
writes (principal_usage, caller_usage, model_usage, key_usage) and applies the
operator's price table so limits and bills can be set from real numbers.
"""

from __future__ import annotations

from fnmatch import fnmatchcase

from .accounts.limits import REPORTING_WINDOW_SECONDS, window_start
from .accounts.principal import level_for
from .routing import matches, private_routes
from .schema import Configuration, ModelPrice
from .store import Store

RANGE_NAMES = ("day", "week", "month", "all_time")
CONSOLE_SOURCE = "console:operator_test"
CONSOLE_LABEL = "Console tests"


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


def friendly_login(login: str) -> str:
    """A readable person name from a tailnet login, or '' when it is not one."""
    if "@" not in login:
        return ""
    return login.split("@", 1)[0].strip()


BASIS_RANK = {"account": 0, "named": 1, "hostname": 2, "login": 3, "address": 4}


def identity_record(
    group: str,
    name: str,
    basis: str,
    address: str,
    login: str,
    account_id: str = "",
) -> dict:
    """One identity row with every field filled in.

    Both identity producers call this, so the report reader never has to guess
    which keys a row carries.
    """
    return {
        "group": group,
        "name": name,
        "basis": basis,
        "account_id": account_id,
        "address": address,
        "login": login,
    }


def caller_identities(store: Store) -> dict:
    """Map each caller source to a human identity, not an address.

    Priority: account name, operator-assigned source name, observed hostname,
    a tailnet login that looks like a person, then an unnamed source kept
    separate by its address. One source can appear in several caller records
    (keyed and unkeyed); the strongest identity wins.
    """
    operator_names = store.caller_source_names()
    account_names = {account["id"]: account["name"] for account in store.accounts()}
    identities = {}
    for caller in store.callers():
        source_key = caller.get("source_key")
        if not source_key:
            continue
        account_id = caller.get("account_id") or ""
        account_name = account_names.get(account_id, "")
        operator_name = operator_names.get(source_key, "")
        hostname = caller.get("source_hostname") or caller.get("reported_name") or ""
        login = caller.get("source_login") or ""
        person = friendly_login(login)
        if account_name:
            name = account_name
            basis = "account"
        elif operator_name:
            name = operator_name
            basis = "named"
        elif hostname:
            name = hostname
            basis = "hostname"
        elif person:
            name = person
            basis = "login"
        else:
            name = "Unnamed caller"
            basis = "address"
        if basis == "address":
            group = "source:" + source_key
        else:
            group = "name:" + name.casefold()
        candidate = identity_record(
            group=group,
            name=name,
            basis=basis,
            address=caller.get("source_address", ""),
            login=login,
            account_id=account_id if basis == "account" else "",
        )
        previous = identities.get(source_key)
        if previous is None or BASIS_RANK[basis] < BASIS_RANK[previous["basis"]]:
            identities[source_key] = candidate
    return identities


def fallback_identity(entry: dict) -> dict:
    """A usage row whose caller record has aged out keeps its own row."""
    if entry["source_key"] == CONSOLE_SOURCE:
        return identity_record(
            group=CONSOLE_SOURCE,
            name=CONSOLE_LABEL,
            basis="console",
            address="",
            login="",
        )
    login = entry.get("login") or ""
    person = friendly_login(login)
    if person:
        return identity_record(
            group="login:" + login.casefold(),
            name=person,
            basis="login",
            address="",
            login=login,
        )
    return identity_record(
        group="source:" + entry["source_key"],
        name="Unnamed caller",
        basis="address",
        address=entry["source_key"].removeprefix("addr:"),
        login=login,
    )


def merge_models(target: dict, entries: list[dict]) -> None:
    """Fold per-source model rows into one model table for the group."""
    for entry in entries:
        merged = target.get(entry["model"])
        if merged is None:
            merged = target[entry["model"]] = {
                "model": entry["model"],
                **Store._empty_ranges(),
            }
        for name in RANGE_NAMES:
            merged[name] = Store._add_usage_totals(merged[name], entry[name])


def caller_report(store: Store, config: Configuration, now: float) -> dict:
    """Every caller identity with token ranges, its model split and charge.

    Rows are consolidated by identity so one person or one named machine is a
    single line even when it appears from several addresses.
    """
    usage = store.caller_usage_ranges(now)
    identities = caller_identities(store)
    overall = {name: Store._empty_usage_totals() for name in RANGE_NAMES}
    groups = {}
    for entry in usage["callers"]:
        identity = identities.get(entry["source_key"]) or fallback_identity(entry)
        group = groups.get(identity["group"])
        if group is None:
            group = groups[identity["group"]] = {
                "id": identity["group"],
                "name": identity["name"],
                "basis": identity["basis"],
                # A reporting read must survive one incomplete identity row;
                # an absent account simply means the row has no account totals.
                "account_id": identity.get("account_id") or "",
                "sources": [],
                "addresses": [],
                "logins": [],
                "ranges": {name: Store._empty_usage_totals() for name in RANGE_NAMES},
                "models": {},
            }
        elif BASIS_RANK[identity["basis"]] < BASIS_RANK[group["basis"]]:
            # Same display name from a stronger source: prefer the account
            # label over a hostname for the row.
            group["name"] = identity["name"]
            group["basis"] = identity["basis"]
            group["account_id"] = identity.get("account_id") or ""
        group["sources"].append(entry["source_key"])
        if identity["address"] and identity["address"] not in group["addresses"]:
            group["addresses"].append(identity["address"])
        if identity["login"] and identity["login"] not in group["logins"]:
            group["logins"].append(identity["login"])
        for name in RANGE_NAMES:
            group["ranges"][name] = Store._add_usage_totals(
                group["ranges"][name], entry[name]
            )
        merge_models(
            group["models"], store.model_usage_ranges(now, source_key=entry["source_key"])
        )
        for name in RANGE_NAMES:
            overall[name] = Store._add_usage_totals(overall[name], entry[name])

    callers = []
    for group in groups.values():
        models = sorted(
            group["models"].values(),
            key=lambda entry: (-entry["all_time"]["total_tokens"], entry["model"]),
        )
        callers.append({
            "id": group["id"],
            "name": group["name"],
            "basis": group["basis"],
            "sources": group["sources"],
            "addresses": group["addresses"],
            "logins": group["logins"],
            "day": group["ranges"]["day"],
            "week": group["ranges"]["week"],
            "month": group["ranges"]["month"],
            "all_time": group["ranges"]["all_time"],
            # An account row also names what was spent through its keys and
            # registered devices, so the portal total is visible beside the
            # host total instead of looking like a contradiction.
            "account_ranges": (
                store.account_usage_ranges(group["account_id"], now)
                if group["account_id"]
                else None
            ),
            "models": models,
            "charge": model_charges(config, models),
        })
    callers.sort(
        key=lambda entry: (-entry["all_time"]["total_tokens"], entry["name"])
    )
    services = []
    for client in config.clients:
        if client.kind == "service":
            periods = store.principal_usage_ranges("key:client:" + client.id, now)
            services.append({"id": client.id, "name": client.name, **periods})
    total_models = store.model_usage_ranges(now)
    for entry in total_models:
        entry["priced"] = price_for(config, entry["model"]) is not None
    return {
        "generated_at": now,
        "accounting_since": usage["accounting_since"],
        "currency": config.pricing[0].currency if config.pricing else "",
        "totals": overall,
        "charge": model_charges(config, total_models),
        "models": total_models,
        "callers": callers,
        "services": services,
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
    # Take both readings under one lock so a concurrent completion cannot
    # appear in the real totals without its corresponding private route.
    with store.lock:
        report = account_report(store, config, account, now, limits)
        private = store.private_model_ranges("account:" + account["id"], now)
    real = {entry["model"]: entry for entry in report["models"]}
    public = {}
    for (model, alias), ranges in private.items():
        merge_models(public, [{"model": alias, **ranges}])
        if model in real:
            for period in RANGE_NAMES:
                for key, count in ranges[period].items():
                    real[model][period][key] -= count
    # Older records have no route attribution. Suppress matching names
    # without assigning those requests to a route they may never have used.
    level = level_for(config, account["level_id"])
    patterns = []
    if level:
        for route in private_routes(config, level):
            patterns.extend(route.primary.model_patterns)
            if route.fallback:
                patterns.extend(route.fallback.model_patterns)
    for model, entry in real.items():
        if entry["all_time"]["requests"] <= 0:
            continue
        if matches(model, patterns):
            entry["model"] = "Other usage"
        merge_models(public, [entry])
    return {
        "generated_at": now,
        "ranges": report["ranges"],
        "models": sorted(public.values(), key=lambda row: -row["all_time"]["total_tokens"]),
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
