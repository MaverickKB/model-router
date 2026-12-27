"""Live serving limits for TensorFold and other OpenAI-compatible endpoints."""

import httpx
import pytest
from test_auto_recovery import router

from gateway.routing import decide
from gateway.runtime_metadata import serving_limits
from gateway.schema import Engine


def tensorfold_health():
    return {
        "status": "ok",
        "model": "current",
        "model_ids": ["current"],
        "max_batch_size": 6,
        "live": {
            "connections": 7,
            "waiting": 1,
            "decode_tokens_per_second": 0,
            "prefill_tokens_per_second": 0,
        },
    }


async def limits(health, properties=None):
    async def upstream(request):
        if request.url.path == "/health":
            return httpx.Response(200, json=health)
        if request.url.path == "/props" and properties is not None:
            return httpx.Response(200, json=properties)
        return httpx.Response(404)

    engine = Engine(name="Local", base_url="http://localhost:8101/v1")
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as http:
        return await serving_limits(http, engine, {})


async def test_tensorfold_capacity_tracks_slot_count():
    health = tensorfold_health()
    assert (await limits(health))["max_inflight"] == 6
    health.update(max_batch_size=3, context_length=524288)
    assert await limits(health) == {"context_length": 524288, "max_inflight": 3}


@pytest.mark.parametrize("size", [True, 0, -1, 1.5, "6", None])
async def test_invalid_batch_size_is_ignored(size):
    health = tensorfold_health()
    health["max_batch_size"] = size
    assert (await limits(health))["max_inflight"] is None


async def test_unrelated_batch_limit_is_not_concurrency():
    health = {"model": "other", "model_ids": ["other"], "max_batch_size": 1024}
    assert (await limits(health))["max_inflight"] is None
    health["live"] = {"connections": 10, "waiting": 1}
    assert (await limits(health))["max_inflight"] is None


async def test_explicit_capacity_takes_precedence():
    health = tensorfold_health()
    assert (await limits(health, {"total_slots": 2}))["max_inflight"] == 2
    health["streams"] = {"max": 4}
    assert (await limits(health))["max_inflight"] == 4
    health["max_inflight"] = 5
    assert (await limits(health))["max_inflight"] == 5
    health["max_concurrent_requests"] = 7
    assert (await limits(health))["max_inflight"] == 7


async def test_auto_advertises_tensorfold_lanes_and_enforces_them(tmp_path):

    async def upstream(request):
        if request.url.path == "/v1/models":
            model = {
                "id": "current",
                "owned_by": "tensorfold",
                "context_length": 524288,
            }
            return httpx.Response(200, json={"data": [model]})
        if request.url.path == "/health":
            return httpx.Response(200, json=tensorfold_health())
        return httpx.Response(404)

    app, engine, client, http = await router(tmp_path, upstream, managed=True)
    async with app.router.lifespan_context(app), http:
        catalog = (await http.get("/v1/models")).json()["data"][0]
        assert catalog["id"] == "auto"
        assert catalog["max_concurrency"] == 6
        assert catalog["context_length"] == 524288
        discovery = app.state.discovery
        discovery.observation(engine.id).inflight = 6
        decision = decide(
            app.state.store.config(), discovery.views(), client, {"model": "auto"}
        )
        assert not decision["candidates"]
