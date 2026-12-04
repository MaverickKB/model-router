"""Usage and charge reporting: the first-class element every caller can read.

These tests prove three things: the proxy records the served model, an
operator can read the whole report, and a caller can read only its own.
Enforcement is untouched, so every case runs with accounts disabled or with
an ordinary client key -- no new gate is introduced.
"""

import time

import httpx
import pytest

from gateway.app import create_app
from gateway.accounts.limits import REPORTING_WINDOW_SECONDS, window_start
from gateway.schema import (
    Client,
    Configuration,
    Engine,
    ModelPrice,
    Route,
    Security,
    Selector,
)
from gateway.store import Store
from gateway.usage_report import charge_for, model_charges, price_for

USAGE = {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18}


def fleet():
    async def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/health"):
            return httpx.Response(200, json={"status": "ok", "max_batch_size": 4})
        if path.endswith("/v1/models"):
            return httpx.Response(200, json={"data": [{"id": "test-model"}]})
        if "chat/completions" in path:
            return httpx.Response(
                200,
                json={
                    "id": "chatcmpl-test",
                    "object": "chat.completion",
                    "created": int(time.time()),
                    "model": "test-model",
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": "ok"},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": dict(USAGE),
                },
            )
        return httpx.Response(404, json={"detail": "not found"})

    return handle


def router(tmp_path, pricing=None):
    app = create_app(
        str(tmp_path), background=False, transport=httpx.MockTransport(fleet())
    )
    store = app.state.store
    policy = Client(name="Shared access")
    engine = Engine(name="Test engine", base_url="http://engine.test/v1")
    route = Route(name="auto", primary=Selector(engine_ids=[engine.id]))
    store.save(
        Configuration(
            engines=[engine],
            routes=[route],
            clients=[policy],
            pricing=pricing or [],
            security=Security(
                operator_auth_enabled=False,
                client_auth_enabled=False,
                anonymous_client_id=policy.id,
            ),
        )
    )
    return app, store, policy


async def ready(app):
    await app.state.discovery.refresh()


async def chat(app, address="192.0.2.10", headers=None):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=(address, 9000)),
        base_url="http://router.test",
    ) as http:
        return await http.post(
            "/v1/chat/completions",
            headers=headers or {},
            json={"model": "auto", "messages": [{"role": "user", "content": "hi"}]},
        )


def operator_client(app):
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 9000)),
        base_url="http://127.0.0.1:8680",
    )


def test_price_lookup_prefers_exact_then_pattern():
    config = Configuration(
        pricing=[
            ModelPrice(model_pattern="DeepSeek-*", prompt_per_million=1.0,
                       completion_per_million=2.0),
            ModelPrice(model_pattern="test-model", prompt_per_million=3.0,
                       completion_per_million=4.0),
        ]
    )
    assert price_for(config, "test-model").prompt_per_million == 3.0
    assert price_for(config, "DeepSeek-V4").prompt_per_million == 1.0
    assert price_for(config, "unpriced-model") is None


def test_charge_uses_prompt_and_completion_rates():
    price = ModelPrice(model_pattern="m", prompt_per_million=1.0,
                       completion_per_million=2.0)
    charge = charge_for(
        {"prompt_tokens": 1_000_000, "completion_tokens": 1_000_000,
         "estimated_tokens": 0},
        price,
    )
    assert charge["prompt_cost"] == 1.0
    assert charge["completion_cost"] == 2.0
    assert charge["total_cost"] == 3.0


def test_model_charges_report_unpriced_tokens(tmp_path):
    store = Store(str(tmp_path))
    now = time.time()
    today = window_start(now, REPORTING_WINDOW_SECONDS)
    store.record_model_usage(
        "addr:192.0.2.10", "addr:192.0.2.10", "priced-model", today,
        REPORTING_WINDOW_SECONDS, 1_000_000, 1_000_000, 0,
    )
    store.record_model_usage(
        "addr:192.0.2.10", "addr:192.0.2.10", "other-model", today,
        REPORTING_WINDOW_SECONDS, 500, 0, 0,
    )
    config = Configuration(
        pricing=[ModelPrice(model_pattern="priced-model", prompt_per_million=1.0,
                            completion_per_million=2.0)]
    )
    models = store.model_usage_ranges(now)
    charge = model_charges(config, models)
    assert charge["day"] == 3.0
    assert charge["priced_tokens"] == 2_000_000
    assert charge["unpriced_tokens"] == 500


def test_principal_ranges_split_day_week_month_and_all_time(tmp_path):
    store = Store(str(tmp_path))
    now = time.time()
    today = window_start(now, REPORTING_WINDOW_SECONDS)
    day = REPORTING_WINDOW_SECONDS
    for offset, prompt, completion in ((0, 10, 5), (3, 20, 6), (10, 30, 7), (40, 40, 8)):
        store.record_principal_usage(
            "account:a1", "account", "Person", "", today - offset * day,
            REPORTING_WINDOW_SECONDS, prompt, completion, 0,
        )
    ranges = store.account_usage_ranges("a1", now)
    assert ranges["day"]["total_tokens"] == 15
    assert ranges["week"]["total_tokens"] == 41
    assert ranges["month"]["total_tokens"] == 78
    assert ranges["all_time"]["total_tokens"] == 126


def test_key_usage_is_split_per_key(tmp_path):
    store = Store(str(tmp_path))
    now = time.time()
    today = window_start(now, REPORTING_WINDOW_SECONDS)
    store.record_key_usage("a1", "k1", today, REPORTING_WINDOW_SECONDS, 10, 1, 0)
    store.record_key_usage("a1", "k2", today, REPORTING_WINDOW_SECONDS, 20, 2, 0)
    rows = store.key_usage_ranges("a1", now)
    by_key = {row["key_id"]: row for row in rows}
    assert by_key["k1"]["day"]["total_tokens"] == 11
    assert by_key["k2"]["day"]["total_tokens"] == 22


@pytest.mark.asyncio
async def test_a_request_records_the_served_model(tmp_path):
    app, store, _ = router(tmp_path)
    await ready(app)
    response = await chat(app)
    assert response.status_code == 200
    models = store.model_usage_ranges()
    assert [entry["model"] for entry in models] == ["test-model"]
    assert models[0]["day"]["total_tokens"] == USAGE["total_tokens"]
    assert models[0]["day"]["requests"] == 1


@pytest.mark.asyncio
async def test_operator_summary_returns_totals_models_and_charge(tmp_path):
    pricing = [
        ModelPrice(model_pattern="test-model", prompt_per_million=1.0,
                   completion_per_million=2.0)
    ]
    app, store, _ = router(tmp_path, pricing=pricing)
    await ready(app)
    await chat(app)
    async with operator_client(app) as http:
        response = await http.get("/api/usage/summary")
    assert response.status_code == 200
    body = response.json()
    assert body["totals"]["day"]["total_tokens"] == USAGE["total_tokens"]
    assert body["callers"][0]["source_key"] == "addr:192.0.2.10"
    assert body["callers"][0]["charge"]["day"] > 0
    assert body["models"][0]["model"] == "test-model"
    assert body["charge"]["day"] == pytest.approx(0.000025)
    assert body["currency"] == "USD"


@pytest.mark.asyncio
async def test_usage_me_returns_only_the_callers_own_numbers(tmp_path):
    app, store, policy = router(tmp_path)
    await ready(app)
    key = store.issue_key(policy.id)
    await chat(app, address="192.0.2.10", headers={"Authorization": f"Bearer {key}"})
    await chat(app, address="192.0.2.11")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("192.0.2.10", 9000)),
        base_url="http://router.test",
    ) as http:
        response = await http.get(
            "/api/usage/me", headers={"Authorization": f"Bearer {key}"}
        )
    assert response.status_code == 200
    body = response.json()
    assert body["principal"]["kind"] == "key"
    assert body["ranges"]["day"]["total_tokens"] == USAGE["total_tokens"]
    assert body["ranges"]["day"]["requests"] == 1


@pytest.mark.asyncio
async def test_usage_me_works_for_a_shared_unkeyed_caller(tmp_path):
    app, store, _ = router(tmp_path)
    await ready(app)
    await chat(app, address="192.0.2.10")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("192.0.2.10", 9000)),
        base_url="http://router.test",
    ) as http:
        response = await http.get("/api/usage/me")
    assert response.status_code == 200
    body = response.json()
    assert body["principal"]["kind"] == "address"
    assert body["ranges"]["day"]["total_tokens"] == USAGE["total_tokens"]


@pytest.mark.asyncio
async def test_summary_is_operator_only(tmp_path):
    app, store, _ = router(tmp_path)
    await ready(app)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("192.0.2.10", 9000)),
        base_url="http://router.test",
    ) as http:
        response = await http.get("/api/usage/summary")
    assert response.status_code == 401
