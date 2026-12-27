"""Operator settings, account-scoped checkout and verified provider callbacks."""

import json
import time
from decimal import ROUND_DOWN, Decimal
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException, Request
from pydantic import SecretStr

from ..schema import Record
from ..security.limits import RateLimit
from . import providers
from .billing import Credit, Plan, conflict
from .mail import validate_origin


class Settings(Record):
    enabled: bool = False
    provider: Literal["stripe", "paypal"] = "stripe"
    origin: str = ""
    stripe_live: bool = False
    paypal_live: bool = False
    stripe_key: SecretStr | None = None
    stripe_webhook: SecretStr | None = None
    paypal_id: SecretStr | None = None
    paypal_secret: SecretStr | None = None
    paypal_webhook: SecretStr | None = None


SECRETS = (
    "stripe_key",
    "stripe_webhook",
    "paypal_id",
    "paypal_secret",
    "paypal_webhook",
)


def settings(billing):
    with billing.store.lock:
        row = billing.db.execute(
            "SELECT body FROM payment_settings WHERE id=1"
        ).fetchone()
        if row:
            return json.loads(billing.store.cipher.decrypt(row[0]))
        return Settings().model_dump()


def redacted(data):
    public = data.copy()
    for field in SECRETS:
        public[field + "_saved"] = bool(public.pop(field))
    return public


def configure(billing, body):
    with billing.store.lock, billing.db:
        old = settings(billing)
        data = body.model_dump()
        for key in SECRETS:
            data[key] = data[key].get_secret_value().strip() if data[key] else old[key]
        if data["origin"]:
            data["origin"] = validate_origin(data["origin"])
        for provider in ("stripe", "paypal"):
            live = provider + "_live"
            if data[live] != old[live]:
                if billing.db.execute(
                    "SELECT 1 FROM billing_orders WHERE provider=? AND status IN ('pending','active')",
                    (provider,),
                ).fetchone():
                    conflict(
                        "Close pending payments and subscriptions before switching environments."
                    )
                for key in SECRETS:
                    if key.startswith(provider) and not getattr(body, key):
                        data[key] = None
        if body.enabled:
            if not data["origin"].startswith("https://"):
                raise HTTPException(
                    422, "Enter the public HTTPS origin for checkout and callbacks."
                )
            if any(not data[k] for k in SECRETS if k.startswith(body.provider)):
                raise HTTPException(
                    422, "Complete all credentials for the selected provider."
                )
            if body.provider == "stripe":
                mode = "live" if body.stripe_live else "test"
                if not data["stripe_key"].startswith(
                    ("sk_" + mode + "_", "rk_" + mode + "_")
                ) or not data["stripe_webhook"].startswith("whsec_"):
                    raise HTTPException(
                        422, "Check Stripe key mode and webhook signing secret."
                    )
        encrypted = billing.store.cipher.encrypt(json.dumps(data))
        billing.db.execute(
            "INSERT OR REPLACE INTO payment_settings VALUES(1,?)", (encrypted,)
        )
        return redacted(data)


def view(billing, account, admin=False):
    with billing.store.lock:
        if not billing.store.account_snapshot(account):
            raise HTTPException(404, "Unknown account.")
        result = billing.summary(account)
        if not admin:
            result.pop("paypal_plan", None)
        if result["mode"] != "off":
            config = settings(billing)
            provider = result["provider"] or config["provider"]
            if admin and result["order"]:
                order = billing.open_order(account)
                result["order_id"] = order["id"]
                result["provider_reference"] = (
                    order.get("subscription") or order.get("remote") or order["id"]
                )
            result.update(
                provider=provider,
                online=config["enabled"] and result["online_allowed"],
                live=config[provider + "_live"],
            )
        return result


def order_for(billing, provider, remote=None, key=None):
    with billing.store.lock:
        row = billing.db.execute(
            "SELECT account_id FROM billing_orders WHERE provider=? AND (remote_id=? OR id=?) AND status IN ('pending','active')",
            (provider, remote, key),
        ).fetchone()
        if row:
            return billing.open_order(row[0])


def write_order(billing, order, status):
    order["status"] = status
    encrypted = billing.store.cipher.encrypt(json.dumps(order))
    billing.db.execute(
        "UPDATE billing_orders SET status=?,remote_id=?,body=? WHERE id=?",
        (status, order.get("remote"), encrypted, order["id"]),
    )


async def checkout(billing, account):
    with billing.store.lock, billing.db:
        config = settings(billing)
        plan = billing.plan(account)
        if not config["enabled"] or plan["mode"] == "off" or not plan["online_allowed"]:
            conflict("Online checkout is disabled.")
        order = billing.open_order(account)
        if order:
            if order["status"] == "active":
                conflict("Subscription already active.")
            if order.get("url"):
                return {"url": order["url"]}
        else:
            price = Decimal(plan["price"])
            provider = config["provider"]
            if plan["mode"] == "api":
                price = (-Decimal(plan["balance"])).quantize(
                    Decimal(".01"), rounding=ROUND_DOWN
                )
                if price <= 0:
                    conflict("No whole cents are due.")
            if plan["mode"] == "subscription":
                if plan["until"] > time.time():
                    conflict("The current subscription period is already paid.")
                if provider == "paypal" and not plan["paypal_plan"]:
                    conflict("The administrator must enter a PayPal plan ID.")
            if plan["currency"] not in (
                "USD",
                "EUR",
                "GBP",
                "CAD",
                "AUD",
                "NZD",
                "CHF",
                "SGD",
                "HKD",
            ):
                conflict("Choose a supported two-decimal checkout currency in Billing.")
            label = "API usage"
            if plan["mode"] != "api":
                unit = "tokens" if plan["unit"] == "tokens" else plan["currency"]
                label = f"API {plan['mode']} · {plan['allowance']} {unit}"
            order = dict(
                plan,
                id=uuid4().hex,
                account=account,
                provider=provider,
                price=f"{price:.2f}",
                label=label,
                created=time.time(),
            )
            billing.db.execute(
                "INSERT INTO billing_orders VALUES(?,?,?,NULL,'pending',?)",
                (
                    order["id"],
                    account,
                    provider,
                    billing.store.cipher.encrypt(json.dumps(order)),
                ),
            )
    # Persist the idempotency key before leaving the router. Timeouts can retry
    # the same operation without opening a second subscription.
    try:
        if order["provider"] == "stripe":
            remote, url = await providers.stripe_checkout(config, order)
        else:
            remote, url = await providers.paypal_checkout(config, order)
    except HTTPException as exc:
        # A definite rejection issued no approval URL. Keep an uncertain
        # network result pending so retry reuses the same request ID.
        if exc.status_code in (409, 422):
            with billing.store.lock, billing.db:
                current = billing.open_order(account)
                if (
                    current
                    and current["id"] == order["id"]
                    and not current.get("remote")
                ):
                    write_order(billing, current, "rejected")
        raise
    with billing.store.lock, billing.db:
        current = billing.open_order(account)
        if (
            not current
            or current["id"] != order["id"]
            or current["status"] != "pending"
        ):
            conflict("Checkout has changed. Refresh the portal.")
        current.update(remote=remote, url=url)
        write_order(billing, current, "pending")
    return {"url": url}


def confirm(
    billing,
    order,
    *,
    reference="",
    value="0",
    currency_code="",
    start=0,
    end=0,
    closed=False,
    subscription="",
):
    with billing.store.lock, billing.db:
        account = order["account"]
        current = billing.open_order(account)
        if not current or current["id"] != order["id"]:
            return
        plan = billing.plan(account)
        if plan["revision"] != current["revision"]:
            conflict("Plan changed during payment.")
        if closed:
            write_order(billing, current, "closed")
            return
        if (
            Decimal(value) != Decimal(order["price"])
            or currency_code.upper() != plan["currency"]
        ):
            conflict("Payment does not match order.")
        recurring = plan["mode"] == "subscription"
        amount = Decimal(plan["allowance"])
        if plan["mode"] == "api":
            amount = Decimal(value)
        if recurring:
            if not start or end <= start or start > time.time() + 300:
                conflict("Invalid subscription period.")
            if start <= plan["period"] or end <= plan["until"]:
                return
            plan.update(period=start, until=end, balance="0")
            current["subscription"] = subscription or current["remote"]
        ref = order["provider"] + ":" + reference
        if billing.post(
            account,
            plan,
            ref,
            order["provider"].title() + " payment",
            amount,
            paid=str(value),
        ):
            current.pop("url", None)
            write_order(billing, current, "active" if recurring else "paid")


async def stripe_hook(billing, request):
    config = settings(billing)
    if not config["stripe_webhook"]:
        raise HTTPException(404)
    kind, obj = providers.stripe_event(
        config, await request.body(), request.headers.get("stripe-signature", "")
    )
    if kind in ("checkout.session.completed", "checkout.session.expired"):
        order = order_for(billing, "stripe", remote=obj["id"])
        if not order or order["id"] != obj.get("client_reference_id"):
            return
        if kind == "checkout.session.expired":
            if order["status"] == "pending":
                confirm(billing, order, closed=True)
        elif (
            order["mode"] != "subscription"
            and obj.get("payment_status") == "paid"
            and obj["mode"] == "payment"
        ):
            confirm(
                billing,
                order,
                reference=obj["id"],
                value=Decimal(obj["amount_total"]) / 100,
                currency_code=obj["currency"],
            )
    elif kind == "customer.subscription.deleted":
        order = order_for(
            billing, "stripe", key=obj.get("metadata", {}).get("router_order")
        )
        if order and order.get("subscription") == obj["id"]:
            confirm(billing, order, closed=True)
    elif kind == "invoice.paid" and obj["status"] == "paid":
        details = (
            (obj.get("parent") or {}).get("subscription_details")
            or obj.get("subscription_details")
            or {}
        )
        key = (details.get("metadata") or {}).get("router_order")
        subscription = details.get("subscription") or obj.get("subscription")
        order = order_for(billing, "stripe", key=key)
        if (
            not order
            or order["mode"] != "subscription"
            or obj.get("billing_reason")
            not in ("subscription_create", "subscription_cycle")
        ):
            return
        if not order.get("remote"):
            raise HTTPException(503, "Waiting for checkout.")
        expected = order.get("subscription")
        if not expected:
            async with providers.stripe_client(config) as client:
                session = await providers.send(
                    client, "GET", "checkout/sessions/" + order["remote"]
                )
                expected = session.get("subscription")
        if (
            not subscription
            or subscription != expected
            or len(obj["lines"]["data"]) != 1
            or obj.get("paid_out_of_band")
        ):
            conflict("Check subscription and invoice.")
        period = obj["lines"]["data"][0]["period"]
        confirm(
            billing,
            order,
            reference=obj["id"],
            value=Decimal(obj["amount_paid"]) / 100,
            currency_code=obj["currency"],
            start=period["start"],
            end=period["end"],
            subscription=subscription,
        )


async def paypal_hook(billing, request):
    config = settings(billing)
    if not config["paypal_webhook"]:
        raise HTTPException(404)
    try:
        event = await request.json()
        resource = event["resource"]
        kind = event["event_type"]
        remote = resource.get("id")
        if kind == "PAYMENT.SALE.COMPLETED":
            remote = resource.get("billing_agreement_id")
        elif kind == "PAYMENT.CAPTURE.COMPLETED":
            remote = resource["supplementary_data"]["related_ids"]["order_id"]
        elif kind not in (
            "CHECKOUT.ORDER.APPROVED",
            "BILLING.SUBSCRIPTION.ACTIVATED",
            "BILLING.SUBSCRIPTION.CANCELLED",
            "BILLING.SUBSCRIPTION.EXPIRED",
        ):
            return
    except (KeyError, AttributeError, ValueError, TypeError):
        raise HTTPException(400, "Invalid PayPal notification.") from None
    if not remote:
        return
    order = order_for(billing, "paypal", remote=providers.identifier(remote))
    if order:
        async with providers.paypal_client(config) as client:
            await providers.paypal_event(client, config, request.headers, event)
            payment = await providers.paypal_payment(client, order)
            confirm(billing, order, **payment)


def admin_payments(router, identity, billing):
    @router.get("/payments")
    async def read_payments(request: Request):
        await identity.require_operator(request)
        return redacted(settings(billing))

    @router.put("/payments")
    async def save_payments(request: Request, body: Settings):
        await identity.require_operator(request, True)
        return configure(billing, body)

    @router.get("/accounts/{account}/billing")
    async def read_plan(account: str, request: Request):
        await identity.require_operator(request)
        return view(billing, account, True)

    @router.put("/accounts/{account}/billing")
    async def save_plan(account: str, body: Plan, request: Request):
        await identity.require_operator(request, True)
        billing.configure(account, body)
        return view(billing, account, True)

    @router.post("/accounts/{account}/billing/credit")
    async def credit(account: str, body: Credit, request: Request):
        await identity.require_operator(request, True)
        billing.credit(account, body)
        return view(billing, account, True)

    @router.post("/accounts/{account}/billing/close/{order_id}")
    async def close_order(account: str, order_id: str, request: Request):
        await identity.require_operator(request, True)
        with billing.store.lock:
            order = billing.open_order(account)
            if not order or order["id"] != order_id:
                conflict("Order changed. Refresh the account.")
            pending = order["status"] == "pending"
            if pending:
                if time.time() - order["created"] < 60:
                    conflict("Allow at least one minute for the provider to respond.")
                confirm(billing, order, closed=True)
        if not pending:
            await providers.cancel_renewal(settings(billing), order)
            confirm(billing, order, closed=True)
        return view(billing, account, True)

    @router.post("/payments/stripe")
    async def stripe_notification(request: Request):
        await stripe_hook(billing, request)
        return {"received": True}

    @router.post("/payments/paypal")
    async def paypal_notification(request: Request):
        await paypal_hook(billing, request)
        return {"received": True}


def portal_payments(router, portal, billing):
    attempts = RateLimit(capacity=8, period=60)

    @router.post("/checkout")
    async def start(request: Request):
        account = await portal.require_account(request, True)
        attempts.take(account["id"])
        return await checkout(billing, account["id"])

    @router.post("/cancel-renewal")
    async def cancel(request: Request):
        account = await portal.require_account(request, True)
        attempts.take(account["id"])
        with billing.store.lock:
            order = billing.open_order(account["id"])
        if not order or order["status"] != "active":
            conflict("No active renewal.")
        await providers.cancel_renewal(settings(billing), order)
        confirm(billing, order, closed=True)
        return view(billing, account["id"])
