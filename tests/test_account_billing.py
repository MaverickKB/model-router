"""Run the account router and provider clients with local HTTP transports."""

import asyncio
import hashlib
import hmac
import json
import time
from datetime import UTC, datetime
from decimal import Decimal
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import HTTPException
from test_account_limits import build, complete
from test_portal_api import ME
from test_portal_api import build as portal

from gateway.accounts import providers
from gateway.accounts.billing import Billing, Credit, Plan
from gateway.schema import ModelPrice

PAY = "/api/v1/payments"
CHECK = "/api/v1/portal/checkout"
KEY = "whsec_fixture"
ORIGIN = "https://router.example.org"
STRIPE = {
    "enabled": True,
    "origin": ORIGIN,
    "stripe_key": "sk_test_fixture",
    "stripe_webhook": KEY,
}
PAYPAL = {
    "enabled": True,
    "provider": "paypal",
    "origin": ORIGIN,
    "paypal_id": "fixture-id",
    "paypal_secret": "fixture-secret",
    "paypal_webhook": "fixture-hook",
}


def prices(setup, model="local-model", rate=1000):
    config = setup.store.config()
    config.pricing = [
        ModelPrice(
            model_pattern=model,
            prompt_per_million=rate,
            completion_per_million=2 * rate,
        )
    ]
    setup.store.save(config)


async def test_amounts_use_admission_price_and_survive_reopen(tmp_path):
    s = await build(tmp_path, budget=None)
    billing = s.app.state.proxy.billing
    account = s.account["id"]
    prices(s)
    billing.configure(account, Plan(mode="api"))
    s.fleet.on_call = lambda *_: prices(s, rate=5000)
    async with s.caller() as http:
        assert (await complete(http, stream=True)).status_code == 200
        prices(s, "other")
        assert (await complete(http)).status_code == 429
    assert len(s.fleet.calls) == 1
    reopened = Billing(s.store, s.limits)
    assert Decimal(reopened.summary(account)["balance"]) == Decimal("-.072")
    assert not billing.holds


@pytest.mark.parametrize("unit", ["money", "tokens"])
async def test_prepaid_concurrency_and_receipts(tmp_path, unit):
    s = await build(tmp_path, budget=None)
    account = s.account["id"]
    b = s.app.state.proxy.billing
    prices(s)
    amount = 80 if unit == "tokens" else ".10"
    b.configure(account, Plan(mode="prepaid", unit=unit, price="4", allowance=amount))
    credit = Credit(
        revision=b.plan(account)["revision"], reference="sample", amount=amount
    )
    async with s.caller() as http:
        assert (await complete(http, max_tokens=30)).status_code == 429
        b.credit(account, credit)
        with pytest.raises(HTTPException):
            b.credit(account, credit)
        s.fleet.gate = asyncio.Event()
        first = asyncio.create_task(complete(http, max_tokens=30))
        await s.fleet.wait_inflight(1)
        assert Decimal(b.summary(account)["held"]) > 0
        assert (await complete(http, max_tokens=30)).status_code == 429
        with pytest.raises(HTTPException):
            b.configure(
                account, Plan(mode="off", revision=credit.revision, close_balance=True)
            )
        s.fleet.gate.set()
        assert (await first).status_code == 200
        assert (await complete(http, max_tokens=30)).status_code == 429
    assert len(s.fleet.calls) == 1
    assert not b.holds
    assert Decimal(b.summary(account)["balance"]) == (
        38 if unit == "tokens" else Decimal(".028")
    )


async def notify(client, kind, obj, valid=True):
    data = json.dumps(
        {"type": kind, "livemode": False, "data": {"object": obj}}
    ).encode()
    now = int(time.time())
    mac = hmac.new(
        KEY.encode(), str(now).encode() + b"." + data, hashlib.sha256
    ).hexdigest()
    signature = f"t={now},v1={mac}" if valid else "invalid"
    return await client.post(
        PAY + "/stripe", content=data, headers={"Stripe-Signature": signature}
    )


async def prepare(admin, account, config, mode):
    path = "/api/v1/accounts/" + account["id"] + "/billing"
    result = await admin.put(PAY, json=config)
    assert result.status_code == 200, result.text
    assert KEY not in result.text and "fixture-secret" not in result.text
    response = await admin.put(
        path,
        json={
            "mode": mode,
            "unit": "tokens",
            "allowance": 500,
            "price": 5,
            "paypal_plan": "P-DEMO",
        },
    )
    assert response.status_code == 200, response.text
    return path


async def test_stripe_checkout_needs_signed_matching_paid_event(tmp_path, monkeypatch):
    h = await portal(tmp_path)
    calls = []

    def handle(request):
        calls.append(parse_qs(request.content.decode()))
        return httpx.Response(
            200, json={"id": "cs_demo", "url": "https://checkout.stripe.com/demo"}
        )

    mock = httpx.MockTransport(handle)
    monkeypatch.setattr(
        providers,
        "stripe_client",
        lambda _: httpx.AsyncClient(base_url="https://example.org", transport=mock),
    )
    async with (
        h.operator() as admin,
        h.activated() as (account, user),
        h.browser("192.0.2.77") as external,
    ):
        assert (await admin.get(PAY)).json()["provider"] == "stripe"
        assert (await external.get(PAY)).status_code in (401, 403)
        assert (await external.post(CHECK)).status_code in (401, 403)
        path = await prepare(admin, account, STRIPE, "prepaid")
        assert (await external.get(path)).status_code in (401, 403)
        assert KEY not in h.dump()
        for _ in range(2):
            assert (
                (await user.post(CHECK))
                .json()["url"]
                .startswith("https://checkout.stripe.com/")
            )
        assert len(calls) == 1
        assert calls[0]["success_url"] == [ORIGIN + "/portal"]
        obj = {
            "id": "cs_demo",
            "client_reference_id": calls[0]["client_reference_id"][0],
            "mode": "payment",
            "payment_status": "paid",
            "amount_total": 500,
            "currency": "usd",
        }
        kind = "checkout.session.completed"
        assert (await notify(external, kind, obj, False)).status_code == 400
        assert (
            await notify(external, kind, dict(obj, amount_total=1))
        ).status_code == 409
        assert (
            await notify(external, kind, dict(obj, payment_status="unpaid"))
        ).status_code == 200
        assert int((await user.get(ME)).json()["billing"]["balance"]) == 0
        for _ in range(2):
            assert (await notify(external, kind, obj)).status_code == 200
        plan = (await user.get(ME)).json()["billing"]
        assert Decimal(plan["balance"]) == 500 and len(plan["history"]) == 1
        async with h.activated("bob") as (_, other):
            assert (await other.get(ME)).json()["billing"]["mode"] == "off"


async def test_stripe_renewal_and_original_provider_cancellation(tmp_path, monkeypatch):
    h = await portal(tmp_path)
    calls = []

    def handle(request):
        calls.append(request)
        return httpx.Response(
            200,
            json={
                "id": "cs_recurring",
                "subscription": "sub_demo",
                "url": "https://checkout.stripe.com/month",
            },
        )

    monkeypatch.setattr(
        providers,
        "stripe_client",
        lambda _: httpx.AsyncClient(
            base_url="https://example.org", transport=httpx.MockTransport(handle)
        ),
    )
    async with h.operator() as admin, h.activated() as (account, user):
        await prepare(admin, account, STRIPE, "subscription")
        assert (await user.post(CHECK)).status_code == 200
        meta = {
            "router_order": parse_qs(calls[0].content.decode())["client_reference_id"][
                0
            ]
        }
        assert (await admin.put(PAY, json=PAYPAL)).status_code == 200
        now = int(time.time())

        def invoice(start):
            return {
                "id": "in_" + str(start),
                "status": "paid",
                "billing_reason": "subscription_cycle",
                "amount_paid": 500,
                "currency": "usd",
                "parent": {
                    "subscription_details": {
                        "metadata": meta,
                        "subscription": "sub_demo",
                    }
                },
                "lines": {"data": [{"period": {"start": start, "end": start + 86400}}]},
            }

        for start in [now - 86400, now, now, now - 86400]:
            assert (
                await notify(admin, "invoice.paid", invoice(start))
            ).status_code == 200
        data = (await user.get(ME)).json()["billing"]
        assert data["order"] == "active" and len(data["history"]) == 2
        assert Decimal(data["balance"]) == 500
        cancelled = await user.post("/api/v1/portal/cancel-renewal")
        assert (
            cancelled.json()["order"] is None
            and cancelled.json()["until"] == now + 86400
        )
        assert calls[-1].url.path == "/subscriptions/sub_demo"


@pytest.mark.parametrize("monthly", [True, False])
async def test_paypal_checked_against_provider(tmp_path, monkeypatch, monthly):
    h = await portal(tmp_path)
    verified = False
    state = {}
    amount = {"currency_code": "USD", "value": "5.00"}

    def handle(request):
        path = request.url.path
        if path.endswith("/token"):
            return httpx.Response(200, json={"access_token": "demo"})
        if path.endswith("verify-webhook-signature"):
            return httpx.Response(
                200, json={"verification_status": "SUCCESS" if verified else "FAILURE"}
            )
        if path.endswith("/plans/P-DEMO"):
            cycle = {
                "frequency": {"interval_unit": "MONTH"},
                "tenure_type": "REGULAR",
                "pricing_scheme": {"fixed_price": amount},
            }
            return httpx.Response(
                200, json={"status": "ACTIVE", "billing_cycles": [cycle]}
            )
        if path.endswith(("/subscriptions", "/orders")):
            body = json.loads(request.content)
            state["id"] = (
                body["custom_id"] if monthly else body["purchase_units"][0]["custom_id"]
            )
            return httpx.Response(
                200,
                json={
                    "id": "PP-123",
                    "links": [
                        {
                            "rel": "approve",
                            "href": "https://www.sandbox.paypal.com/approval",
                        }
                    ],
                },
            )
        if path.endswith("/capture"):
            return httpx.Response(
                200,
                json={
                    "purchase_units": [
                        {
                            "payments": {
                                "captures": [
                                    {
                                        "id": "capture",
                                        "status": "COMPLETED",
                                        "amount": amount,
                                    }
                                ]
                            }
                        }
                    ]
                },
            )
        if not monthly:
            return httpx.Response(
                200,
                json={
                    "status": "APPROVED",
                    "purchase_units": [{"custom_id": state["id"]}],
                },
            )
        info = {
            "last_payment": {"amount": amount, "time": datetime.now(UTC).isoformat()},
            "next_billing_time": datetime.fromtimestamp(
                time.time() + 86400, UTC
            ).isoformat(),
        }
        return httpx.Response(
            200,
            json={
                "plan_id": "P-DEMO",
                "custom_id": state["id"],
                "status": "ACTIVE",
                "billing_info": info,
            },
        )

    monkeypatch.setattr(
        providers,
        "paypal_client",
        lambda _: httpx.AsyncClient(
            base_url="https://example.org", transport=httpx.MockTransport(handle)
        ),
    )
    async with h.operator() as admin, h.activated() as (account, user):
        await prepare(admin, account, PAYPAL, "subscription" if monthly else "prepaid")
        assert (await user.post(CHECK)).status_code == 200
        headers = {
            "paypal-" + k: "test"
            for k in [
                "auth-algo",
                "cert-url",
                "transmission-id",
                "transmission-sig",
                "transmission-time",
            ]
        }
        event = {
            "event_type": "PAYMENT.SALE.COMPLETED"
            if monthly
            else "CHECKOUT.ORDER.APPROVED",
            "resource": {"id": "PP-123", "billing_agreement_id": "PP-123"},
        }
        assert (
            await admin.post(PAY + "/paypal", headers=headers, json=event)
        ).status_code == 400
        verified = True
        for _ in range(2):
            assert (
                await admin.post(PAY + "/paypal", headers=headers, json=event)
            ).status_code == 200
        assert Decimal((await user.get(ME)).json()["billing"]["balance"]) == 500


async def test_provider_rejection_and_manual_only_plan(tmp_path, monkeypatch):
    h = await portal(tmp_path)

    def handle(request):
        return httpx.Response(400, json={"error": "configuration rejected"})

    mock = httpx.MockTransport(handle)
    monkeypatch.setattr(
        providers,
        "stripe_client",
        lambda _: httpx.AsyncClient(base_url="https://example.org", transport=mock),
    )
    async with h.operator() as admin, h.activated() as (account, user):
        path = await prepare(admin, account, STRIPE, "prepaid")
        assert (await user.post(CHECK)).status_code == 422
        result = (await admin.get(path)).json()
        assert result["order"] is None
        payload = {
            "mode": "prepaid",
            "unit": "tokens",
            "price": "3",
            "allowance": "200",
            "revision": result["revision"],
            "online_allowed": False,
        }
        assert (await admin.put(path, json=payload)).status_code == 200
        assert (await user.post(CHECK)).status_code == 409
        assert not (await user.get(ME)).json()["billing"]["online"]
