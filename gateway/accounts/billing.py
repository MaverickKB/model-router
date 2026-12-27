"""Account plans, in-flight reservations and posted amounts in the plan's unit."""

import json
import time
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import Field

from ..schema import ModelPrice, Record
from ..usage_report import price_for
from .limits import DEFAULT_COMPLETION_RESERVE, Refusal, estimate_prompt_tokens
from .principal import level_for

ZERO = Decimal(0)


def media_price(price: ModelPrice | None, unit: str, capability: str) -> Decimal | None:
    if price is None:
        return None
    rates = price.media_tokens if unit == "tokens" else price.media_fees
    rate = rates.get(capability)
    if rate is None:
        return None
    return Decimal(str(rate))


class Plan(Record):
    revision: str = ""
    mode: Literal["off", "api", "prepaid", "subscription"]
    unit: Literal["money", "tokens"] = "money"
    currency: str = Field(default="USD", pattern="^[A-Z]{3}$")
    allowance: Decimal = Field(default=ZERO, ge=0, max_digits=15, decimal_places=2)
    price: Decimal = Field(default=ZERO, ge=0, max_digits=8, decimal_places=2)
    paypal_plan: str = Field(default="", pattern="^(P-[A-Z0-9]{4,60})?$")
    close_balance: bool = False
    online_allowed: bool = True


class Credit(Record):
    revision: str
    reference: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9._-]+$")
    amount: Decimal = Field(gt=0, max_digits=15, decimal_places=2)


@dataclass
class Hold:
    account: str
    period: int
    model: str
    prompt_rate: Decimal
    output_rate: Decimal
    amount: Decimal
    media_capability: str | None = None


def conflict(message):
    raise HTTPException(409, message)


class Billing:
    def __init__(self, store, limits):
        self.store = store
        self.db = store.db
        self.limits = limits
        self.holds: dict[str, Hold] = {}

    # Each read/modify/write is under the same store lock, including webhooks.
    def plan(self, account):
        row = self.db.execute(
            "SELECT body FROM billing_plans WHERE account_id=?", (account,)
        ).fetchone()
        if row:
            return json.loads(row[0])
        return {"revision": "", "mode": "off", "balance": "0", "period": 0, "until": 0}

    def save(self, account, plan):
        self.db.execute(
            "INSERT OR REPLACE INTO billing_plans VALUES(?,?)",
            (account, json.dumps(plan)),
        )

    def post(self, account, plan, reference, kind, amount, **details):
        entry = dict(
            kind=kind,
            amount=str(amount),
            unit=plan["unit"],
            currency=plan["currency"],
            revision=plan["revision"],
            period=plan["period"],
            **details,
        )
        cursor = self.db.execute(
            "INSERT OR IGNORE INTO billing_ledger VALUES(?,?,?,?)",
            (reference, account, time.time(), json.dumps(entry)),
        )
        if cursor.rowcount:
            plan["balance"] = str(Decimal(plan["balance"]) + amount)
            self.save(account, plan)
        return bool(cursor.rowcount)

    def open_order(self, account):
        row = self.db.execute(
            "SELECT id,provider,remote_id,status,body FROM billing_orders WHERE account_id=? AND status IN ('pending','active')",
            (account,),
        ).fetchone()
        if row:
            order = json.loads(self.store.cipher.decrypt(row[4]))
            order.update(
                id=row[0],
                provider=row[1],
                remote=row[2],
                status=row[3],
            )
            return order

    def configure(self, account, body):
        with self.store.lock, self.db:
            owner = self.store.account_snapshot(account)
            if not owner:
                raise HTTPException(404, "Unknown account.")
            level = level_for(self.store.config(), owner["level_id"])
            if body.mode != "off" and level and level.access_type == "vip":
                conflict(
                    "Move this account to a standard or paid level before enabling billing."
                )
            old = self.plan(account)
            if old["revision"] != body.revision:
                conflict("Plan changed. Refresh before saving.")
            if self.open_order(account):
                conflict("Finish checkout or cancel renewal before changing plans.")
            if self.limits.active(account) or any(
                h.account == account for h in self.holds.values()
            ):
                conflict("Wait for active requests to finish.")
            if (
                Decimal(old["balance"]) or old["until"] > time.time()
            ) and not body.close_balance:
                conflict("Confirm closing the previous balance and any paid time.")
            if old["mode"] != "off":
                self.post(
                    account,
                    old,
                    "close:" + old["revision"],
                    "Plan closed",
                    -Decimal(old["balance"]),
                )
            if body.mode == "off":
                self.db.execute(
                    "DELETE FROM billing_plans WHERE account_id=?", (account,)
                )
                return
            if body.mode == "api":
                body.unit = "money"
                body.allowance = body.price = ZERO
            elif not body.allowance or not body.price:
                raise HTTPException(422, "Set both the purchase price and allowance.")
            if body.unit == "tokens" and body.allowance % 1:
                raise HTTPException(422, "Allowances must use whole tokens.")
            if body.unit == "money" and not any(
                p.currency == body.currency for p in self.store.config().pricing
            ):
                raise HTTPException(
                    422, "Save matching model prices in this currency first."
                )
            plan = body.model_dump(mode="json", exclude={"close_balance"})
            plan.update(revision=uuid4().hex, period=0, until=0, balance="0")
            self.save(account, plan)

    def credit(self, account, body):
        with self.store.lock, self.db:
            plan = self.plan(account)
            if plan["mode"] == "off" or plan["revision"] != body.revision:
                conflict("Refresh the plan before posting credit.")
            ref = "manual:" + account + ":" + body.reference
            if self.db.execute(
                "SELECT 1 FROM billing_ledger WHERE reference=?", (ref,)
            ).fetchone():
                conflict("This reference has already been posted.")
            if plan["unit"] == "tokens" and body.amount % 1:
                raise HTTPException(422, "Use whole tokens.")
            if plan["mode"] == "subscription":
                if self.open_order(account) or plan["until"] > time.time():
                    conflict("A subscription is already pending or paid.")
                if body.amount != Decimal(plan["allowance"]):
                    conflict("Apply exactly one full allowance.")
                plan.update(
                    period=int(time.time()),
                    until=int(time.time()) + 30 * 86400,
                    balance="0",
                )
            if plan["mode"] == "api" and self.open_order(account):
                conflict("Resolve the outstanding payment before granting credit.")
            self.post(account, plan, ref, "Manual credit", body.amount)

    def reserved(self, account, period, exclude=None):
        total = ZERO
        for key, hold in self.holds.items():
            if key != exclude and hold.account == account and hold.period == period:
                total += hold.amount
        return total

    def summary(self, account):
        with self.store.lock:
            plan = self.plan(account)
            if plan["mode"] == "off":
                return plan
            held = self.reserved(account, plan["period"])
            available = Decimal(plan["balance"]) - held
            if plan["mode"] == "subscription" and plan["until"] <= time.time():
                available = ZERO
            rows = self.db.execute(
                "SELECT ts,body FROM billing_ledger WHERE account_id=? ORDER BY ts DESC LIMIT 10",
                (account,),
            )
            history = []
            for ts, body in rows:
                entry = json.loads(body)
                history.append(
                    {
                        "ts": ts,
                        "kind": entry["kind"],
                        "amount": entry["amount"],
                        "unit": entry["unit"],
                        "currency": entry["currency"],
                        "estimated": entry.get("estimated", False),
                    }
                )
            order = self.open_order(account)
            plan.update(
                available=str(available),
                held=str(held),
                history=history,
                order=order["status"] if order else None,
                provider=order["provider"] if order else None,
            )
            return plan

    def reserve(self, account, key, config, model, body, *, media_capability=None):
        with self.store.lock:
            self.holds.pop(key, None)
            owner = self.store.account_snapshot(account)
            level = level_for(config, owner["level_id"]) if owner else None
            if level is None:
                return Refusal("billing_limit", "Account level unavailable.", None)
            plan = self.plan(account)
            if plan["mode"] == "off":
                if level.access_type == "paid":
                    return Refusal(
                        "billing_limit", "This level requires a billing plan.", None
                    )
                return
            if plan["mode"] == "subscription" and plan["until"] <= time.time():
                return Refusal(
                    "billing_limit",
                    "This account needs a paid subscription period.",
                    None,
                )
            prompt_rate = output_rate = Decimal(1)
            multiplier = Decimal(1)
            price = price_for(config, model)
            if plan["unit"] == "money":
                multiplier = Decimal(level.price_percent) / 100
                if not price or price.currency != plan["currency"]:
                    return Refusal(
                        "billing_limit",
                        "No matching price in the account currency.",
                        None,
                    )
                prompt_rate = (
                    Decimal(str(price.prompt_per_million)) * multiplier / 1000000
                )
                output_rate = (
                    Decimal(str(price.completion_per_million)) * multiplier / 1000000
                )
            if media_capability:
                rate = media_price(price, plan["unit"], media_capability)
                if rate is None:
                    return Refusal(
                        "billing_limit", "No per-call price for this operation.", None
                    )
                amount = rate * multiplier
                if plan["mode"] != "api":
                    available = Decimal(plan["balance"]) - self.reserved(
                        account, plan["period"]
                    )
                    if amount > available:
                        return Refusal(
                            "billing_limit",
                            "Insufficient credit for this operation.",
                            None,
                        )
                self.holds[key] = Hold(
                    account, plan["period"], model, ZERO, ZERO, amount, media_capability
                )
                return
            prompt = estimate_prompt_tokens(body)
            output = body.get(
                "max_completion_tokens",
                body.get("max_tokens", DEFAULT_COMPLETION_RESERVE),
            )
            copies = body.get("n", 1)
            if any(type(x) != int or x < 1 for x in (output, copies)):
                return Refusal(
                    "billing_limit",
                    "Use positive integer token and output counts.",
                    None,
                )
            if plan["mode"] != "api":
                available = Decimal(plan["balance"]) - self.reserved(
                    account, plan["period"]
                )
                implicit = (
                    "max_completion_tokens" not in body and "max_tokens" not in body
                )
                if implicit and output_rate:
                    affordable = int(
                        (available - prompt * prompt_rate) / (output_rate * copies)
                    )
                    output = min(output, max(1, affordable))
                if prompt * prompt_rate + output * copies * output_rate > available:
                    return Refusal(
                        "billing_limit",
                        "Insufficient available credit. Reduce max_tokens or check Billing in the portal.",
                        None,
                    )
                if (
                    output_rate
                    and "max_completion_tokens" not in body
                    and "max_tokens" not in body
                    and "model" in body
                ):
                    body["max_tokens"] = output
            amount = prompt * prompt_rate + output * copies * output_rate
            self.holds[key] = Hold(
                account, plan["period"], model, prompt_rate, output_rate, amount
            )

    def settle(self, key, usage, *, media_capability=None):
        with self.store.lock, self.db:
            hold = self.holds.get(key)
            if not hold:
                return
            # A fixed fee applies to a successful media response, even when the
            # provider has no token meter. A failed attempt releases its hold.
            if hold.media_capability:
                cost = (
                    hold.amount if media_capability == hold.media_capability else ZERO
                )
            else:
                cost = (
                    usage.prompt_tokens * hold.prompt_rate
                    + usage.completion_tokens * hold.output_rate
                )
            if cost or (usage.total and not hold.media_capability):
                plan = self.plan(hold.account)
                # Protect other requests' reservations and never debit a later period.
                debit = cost
                current = plan.copy()
                if plan["period"] != hold.period:
                    plan.update(period=hold.period, balance=str(hold.amount))
                if plan["mode"] != "api":
                    remaining = Decimal(plan["balance"]) - self.reserved(
                        hold.account, hold.period, key
                    )
                    debit = min(cost, max(ZERO, remaining))
                self.post(
                    hold.account,
                    plan,
                    "usage:" + key,
                    hold.media_capability or "API usage",
                    -debit,
                    model=hold.model,
                    estimated=False if hold.media_capability else usage.estimated,
                    prompt=usage.prompt_tokens,
                    output=usage.completion_tokens,
                    prompt_rate=str(hold.prompt_rate),
                    output_rate=str(hold.output_rate),
                    uncovered=str(cost - debit),
                )
                if current["period"] != hold.period:
                    self.save(hold.account, current)
            del self.holds[key]
