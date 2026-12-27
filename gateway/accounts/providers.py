"""Hosted checkout adapters. Only provider API responses supply payment evidence."""

import json
import re
from datetime import datetime
from decimal import Decimal
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from stripe import SignatureVerificationError, WebhookSignature

from .billing import conflict


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch("[a-zA-Z0-9_-]{3,256}", value):
        raise HTTPException(400, "Invalid provider identifier.")
    return value


async def send(client, method, path, **options):
    try:
        response = await client.request(method, path, **options)
        if response.status_code in (400, 401, 403, 404, 422):
            raise HTTPException(
                422,
                "Provider rejected the request. Check credentials, plan and amount.",
            )
        response.raise_for_status()
        return response.json() if response.content else {}
    except (httpx.HTTPError, ValueError):
        raise HTTPException(
            502,
            "Payment service unavailable or settings rejected. Check the provider dashboard.",
        ) from None


def hosted(url, provider):
    parts = urlsplit(url)
    hosts = {
        "stripe": {"checkout.stripe.com"},
        "paypal": {"www.paypal.com", "www.sandbox.paypal.com"},
    }
    if parts.scheme != "https" or parts.netloc not in hosts[provider]:
        raise HTTPException(502, "Unexpected checkout destination.")
    return url


def stripe_client(settings):
    return httpx.AsyncClient(
        base_url="https://api.stripe.com/v1/",
        headers={
            "Authorization": "Bearer " + settings["stripe_key"],
            "Stripe-Version": "2025-06-30.basil",
        },
        timeout=12,
        trust_env=False,
    )


async def stripe_checkout(settings, order):
    home = settings["origin"] + "/portal"
    recurring = order["mode"] == "subscription"
    data = {
        "success_url": home,
        "cancel_url": home,
        "mode": "subscription" if recurring else "payment",
        "client_reference_id": order["id"],
        "payment_method_types[0]": "card",
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": order["currency"].lower(),
        "line_items[0][price_data][unit_amount]": str(
            int(Decimal(order["price"]) * 100)
        ),
        "line_items[0][price_data][product_data][name]": order["label"],
    }
    if recurring:
        data["line_items[0][price_data][recurring][interval]"] = "month"
        data["subscription_data[metadata][router_order]"] = order["id"]
    async with stripe_client(settings) as client:
        result = await send(
            client,
            "POST",
            "checkout/sessions",
            data=data,
            headers={"Idempotency-Key": order["id"]},
        )
    return identifier(result["id"]), hosted(result["url"], "stripe")


def stripe_event(settings, raw, signature):
    try:
        WebhookSignature.verify_header(
            raw.decode(), signature, settings["stripe_webhook"], tolerance=300
        )
        event = json.loads(raw)
        if event["livemode"] != settings["stripe_live"]:
            raise ValueError
        return event["type"], event["data"]["object"]
    except (SignatureVerificationError, ValueError, TypeError, KeyError):
        raise HTTPException(400, "Invalid Stripe notification.") from None


async def paypal_login(client, settings):
    result = await send(
        client,
        "POST",
        "/v1/oauth2/token",
        auth=(settings["paypal_id"], settings["paypal_secret"]),
        data={"grant_type": "client_credentials"},
    )
    client.headers["Authorization"] = "Bearer " + result["access_token"]


def paypal_client(settings):
    host = "api-m.paypal.com" if settings["paypal_live"] else "api-m.sandbox.paypal.com"
    return httpx.AsyncClient(base_url="https://" + host, timeout=12, trust_env=False)


def verify_plan(plan, order):
    cycles = plan.get("billing_cycles", [])
    cycle = cycles[0] if len(cycles) == 1 else {}
    price = cycle.get("pricing_scheme", {}).get("fixed_price", {})
    setup = plan.get("payment_preferences", {}).get("setup_fee", {})
    frequency = cycle.get("frequency", {})
    if (
        plan.get("status") != "ACTIVE"
        or cycle.get("tenure_type") != "REGULAR"
        or frequency.get("interval_unit") != "MONTH"
        or frequency.get("interval_count", 1) != 1
        or cycle.get("total_cycles", 0) != 0
        or Decimal(setup.get("value", "0"))
        or Decimal(plan.get("taxes", {}).get("percentage", "0"))
        or price.get("currency_code") != order["currency"]
        or Decimal(price.get("value", "0")) != Decimal(order["price"])
    ):
        conflict(
            "PayPal needs an active monthly plan matching the price and currency, with no trial, setup fee or extra tax."
        )


async def paypal_checkout(settings, order):
    home = settings["origin"] + "/portal"
    context = {
        "return_url": home,
        "cancel_url": home,
        "shipping_preference": "NO_SHIPPING",
    }
    async with paypal_client(settings) as client:
        await paypal_login(client, settings)
        if order["mode"] == "subscription":
            plan_id = identifier(order["paypal_plan"])
            plan = await send(client, "GET", "/v1/billing/plans/" + plan_id)
            verify_plan(plan, order)
            path = "/v1/billing/subscriptions"
            body = {
                "plan_id": plan_id,
                "custom_id": order["id"],
                "application_context": context | {"user_action": "SUBSCRIBE_NOW"},
            }
        else:
            path = "/v2/checkout/orders"
            amount = {"currency_code": order["currency"], "value": order["price"]}
            body = {
                "intent": "CAPTURE",
                "purchase_units": [
                    {
                        "custom_id": order["id"],
                        "description": order["label"],
                        "amount": amount,
                    }
                ],
                "payment_source": {
                    "paypal": {
                        "experience_context": context | {"user_action": "PAY_NOW"}
                    }
                },
            }
        result = await send(
            client, "POST", path, json=body, headers={"PayPal-Request-Id": order["id"]}
        )
        for link in result.get("links", []):
            if link["rel"] in ("approve", "payer-action"):
                return identifier(result["id"]), hosted(link["href"], "paypal")
    raise HTTPException(502, "Missing PayPal approval link.")


async def paypal_event(client, settings, headers, event):
    checks = {"webhook_id": settings["paypal_webhook"], "webhook_event": event}
    for key in (
        "auth_algo",
        "cert_url",
        "transmission_id",
        "transmission_sig",
        "transmission_time",
    ):
        header = "paypal-" + key.replace("_", "-")
        if not headers.get(header):
            raise HTTPException(400, "Incomplete PayPal signature.")
        checks[key] = headers[header]
    await paypal_login(client, settings)
    result = await send(
        client, "POST", "/v1/notifications/verify-webhook-signature", json=checks
    )
    if result.get("verification_status") != "SUCCESS":
        raise HTTPException(400, "Invalid PayPal notification.")


async def paypal_payment(client, order):
    remote = identifier(order["remote"])
    if order["mode"] == "subscription":
        result = await send(client, "GET", "/v1/billing/subscriptions/" + remote)
        if (
            result.get("custom_id") != order["id"]
            or result.get("plan_id") != order["paypal_plan"]
        ):
            conflict("PayPal subscription does not match this order.")
        if result["status"] in ("CANCELLED", "EXPIRED"):
            return {"closed": True}
        info = result.get("billing_info", {})
        payment = info.get("last_payment")
        if (
            result["status"] != "ACTIVE"
            or not payment
            or not info.get("next_billing_time")
        ):
            raise HTTPException(503, "Awaiting PayPal billing confirmation.")
        start = int(datetime.fromisoformat(payment["time"]).timestamp())
        end = int(datetime.fromisoformat(info["next_billing_time"]).timestamp())
        return dict(
            reference=remote + ":" + str(start),
            start=start,
            end=end,
            **payment["amount"],
        )
    path = "/v2/checkout/orders/" + remote
    result = await send(client, "GET", path)
    unit = result["purchase_units"][0]
    if unit.get("custom_id") != order["id"]:
        conflict("PayPal order mismatch.")
    if result["status"] == "APPROVED":
        result = await send(
            client,
            "POST",
            path + "/capture",
            json={},
            headers={"PayPal-Request-Id": "cap-" + order["id"]},
        )
        unit = result["purchase_units"][0]
    captures = unit.get("payments", {}).get("captures", [])
    if len(captures) != 1 or captures[0]["status"] != "COMPLETED":
        raise HTTPException(503, "Awaiting PayPal capture confirmation.")
    return dict(reference=captures[0]["id"], **captures[0]["amount"])


async def cancel_renewal(settings, order):
    if order["provider"] == "stripe":
        async with stripe_client(settings) as client:
            await send(
                client,
                "POST",
                "subscriptions/" + identifier(order["subscription"]),
                data={"cancel_at_period_end": "true"},
            )
    else:
        async with paypal_client(settings) as client:
            await paypal_login(client, settings)
            await send(
                client,
                "POST",
                "/v1/billing/subscriptions/" + identifier(order["remote"]) + "/cancel",
                json={"reason": "Account holder requested cancellation"},
            )
