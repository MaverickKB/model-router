"""Tier policies, account changes and media reservations through the shared store."""

from decimal import Decimal

import pytest
from fastapi import HTTPException
from test_account_limits import build, complete
from test_portal_api import ME
from test_portal_api import build as portal

from gateway.accounts.billing import Credit, Plan
from gateway.accounts.limits import Usage
from gateway.schema import AccountLevel, ModelPrice, ModelSettings


def configure_prices(setup, **media):
    config = setup.store.config()
    config.account_levels[0].price_percent = 75
    config.pricing = [
        ModelPrice(
            model_pattern="local-model",
            prompt_per_million=1000,
            completion_per_million=2000,
            **media,
        )
    ]
    return setup.store.save(config)


async def test_paid_level_needs_plan_and_honors_admitted_rate(tmp_path):
    setup = await build(tmp_path, budget=None)
    billing = setup.app.state.proxy.billing
    account = setup.account["id"]
    config = configure_prices(setup)
    config.account_levels[0].access_type = "paid"
    config = setup.store.save(config)
    assert not setup.store.has_billing_plan(account)
    assert (
        billing.reserve(account, "first", config, "local-model", {}).code
        == "billing_limit"
    )
    async with setup.caller() as http:
        assert (await complete(http)).status_code in (402, 403, 429)
        assert not setup.fleet.calls
        billing.configure(account, Plan(mode="api"))
        assert setup.store.billing_terms(account) == ("money", "USD")

        def change_price(*args):
            config.account_levels[0].price_percent = 125
            setup.store.save(config)
            setup.fleet.on_call = None

        setup.fleet.on_call = change_price
        assert (await complete(http)).status_code == 200
        assert Decimal(billing.summary(account)["balance"]) == Decimal("-.054")
        assert (await complete(http)).status_code == 200
        assert Decimal(billing.summary(account)["balance"]) == Decimal("-.144")


async def test_vip_rejects_existing_and_new_billing(tmp_path):
    setup = await build(tmp_path, budget=None, max_concurrency=None)
    account = setup.account["id"]
    billing = setup.app.state.proxy.billing
    config = configure_prices(setup)
    vip = AccountLevel(name="Unmetered", route_names=["private"], access_type="vip")
    config.account_levels.append(vip)
    config = setup.store.save(config)
    billing.configure(account, Plan(mode="api"))
    with pytest.raises(ValueError, match="billing"):
        setup.store.update_account(account, level_id=vip.id)
    config.account_levels[0].access_type = "vip"
    with pytest.raises(ValueError, match="billing"):
        setup.store.save(config)
    assert setup.store.account_snapshot(account)["level_id"] != vip.id
    assert setup.store.config().account_levels[0].access_type == "standard"
    billing.configure(
        account, Plan(mode="off", revision=billing.plan(account)["revision"])
    )
    assert not setup.store.has_billing_plan(account)
    setup.store.update_account(account, level_id=vip.id)
    with pytest.raises(HTTPException, match="standard or paid"):
        billing.configure(account, Plan(mode="api"))
    async with setup.caller() as http:
        assert (await complete(http)).status_code == 200
        assert (await complete(http, model="free")).status_code == 403
    assert not billing.holds


@pytest.mark.parametrize("operation", ["speech", "transcription", "image_generation"])
@pytest.mark.parametrize("unit,amount", [("money", "0.30"), ("tokens", "40")])
async def test_media_debits_only_successful_calls(tmp_path, operation, unit, amount):
    setup = await build(tmp_path, budget=None)
    account = setup.account["id"]
    billing = setup.app.state.proxy.billing
    config = configure_prices(setup)
    billing.configure(
        account, Plan(mode="prepaid", unit=unit, allowance=amount, price="8")
    )
    billing.credit(
        account,
        Credit(
            revision=billing.plan(account)["revision"], reference="paid", amount=amount
        ),
    )

    def reserve(key):
        return billing.reserve(
            account, key, config, "local-model", {}, media_capability=operation
        )

    assert reserve("missing").code == "billing_limit"
    assert not billing.holds
    config = configure_prices(
        setup, media_tokens={operation: 40}, media_fees={operation: 0.40}
    )
    assert reserve("first") is None
    assert Decimal(billing.summary(account)["held"]) == Decimal(amount)
    assert reserve("second").code == "billing_limit"
    billing.settle("first", Usage(14, 0, True))
    assert Decimal(billing.summary(account)["balance"]) == Decimal(amount)
    assert reserve("third") is None
    billing.settle("third", Usage(0, 0, True), media_capability=operation)
    billing.settle("third", Usage(1, 1, False), media_capability=operation)
    assert not billing.holds
    summary = billing.summary(account)
    assert Decimal(summary["balance"]) == 0
    assert summary["history"][0]["kind"] == operation
    assert not summary["history"][0]["estimated"]
    assert reserve("fourth").code == "billing_limit"


async def test_portal_operations_obey_tier_and_model_permissions(tmp_path):
    setup = await portal(tmp_path)
    config = configure_prices(setup, media_fees={"speech": 0.01})
    config.account_levels[0].access_type = "paid"
    config.engines[0].model_settings["local-model"] = ModelSettings(
        capabilities=["text", "vision", "speech", "transcription"]
    )
    setup.store.save(config)
    await setup.app.state.discovery.refresh()
    async with setup.activated() as (account, user):
        level = (await user.get(ME)).json()["level"]
        assert level["access_type"] == "paid"
        assert level["price_percent"] == 75
        assert not any(route["ready"] for route in level["routes"])
        setup.app.state.proxy.billing.configure(account["id"], Plan(mode="api"))
        level = (await user.get(ME)).json()["level"]
        routes = {route["name"]: route["operations"] for route in level["routes"]}
        assert set(routes["private"]) == {"text", "vision", "speech"}
        assert routes["cloud-only"] == []
