"""Route branding is a presentation policy. Pricing and operator evidence stay real."""

import json
import time

import pytest
from test_account_limits import build, complete
from test_portal_api import ME
from test_portal_api import build as portal

from gateway.model_visibility import PublicStream, public_document
from gateway.schema import ModelPrice
from gateway.usage_report import portal_usage


def protect(store, recovery=0):
    config = store.config()
    route = next(r for r in config.routes if r.name == "private")
    route.hide_served_model = True
    route.recovery_seconds = recovery
    config.account_levels[0].allow_direct_models = True
    config.pricing = [
        ModelPrice(
            model_pattern="local-model",
            prompt_per_million=10,
            completion_per_million=20,
        )
    ]
    store.save(config)


async def test_alias_catalog_receipts_and_history_after_backend_swap(tmp_path):
    s = await build(tmp_path, budget=None)
    protect(s.store)
    async with s.caller() as client:
        models = (await client.get("/v1/models")).json()["data"]
        names = [item["id"] for item in models]
        assert "private" in names and "local-model" not in names
        assert (await complete(client, model="local-model")).status_code == 404
        response = await complete(client)
        assert response.json()["model"] == "private"
        assert response.headers["x-router-model"] == "private"
        assert "x-router-engine" not in response.headers
        assert s.fleet.calls[-1][1]["model"] == "local-model"
        for host in s.fleet.models:
            s.fleet.models[host] = ["replacement"]
        await s.app.state.discovery.refresh()
        response = await complete(client)
        assert response.json()["model"] == "private"
        assert s.fleet.calls[-1][1]["model"] == "replacement"
    rows = s.store.model_usage_ranges()
    assert {r["model"] for r in rows} == {"local-model", "replacement"}
    report = portal_usage(s.store, s.store.config(), s.account, time.time())
    assert [r["model"] for r in report["models"]] == ["private"]
    assert report["models"][0]["day"]["requests"] == 2
    assert report["charge"]["priced_tokens"] == 42
    assert report["charge"]["unpriced_tokens"] == 42


@pytest.mark.parametrize("recovery", [0, 10])
async def test_stream_alias_usage_and_fallback(tmp_path, recovery):
    s = await build(tmp_path, budget=None)
    protect(s.store, recovery)
    s.fleet.statuses = [503, 200]
    s.fleet.usage = None
    s.fleet.stream_documents = [
        {
            "model": "local-model",
            "system_fingerprint": "private-build",
            "choices": [{"delta": {"content": "hi"}}],
        },
        {
            "model": "local-model",
            "usage": {"prompt_tokens": 10, "completion_tokens": 1},
            "choices": [],
        },
    ]
    async with s.caller() as client:
        response = await complete(client, stream=True)
    assert len(s.fleet.calls) == 2
    assert "local-model" not in response.text and "private-build" not in response.text
    assert response.text.count('"model":"private"') == 2
    assert "hi" in response.text and "[DONE]" in response.text
    assert s.store.model_usage_ranges()[0]["day"]["total_tokens"] == 11


def test_fragmented_stream_metadata_and_errors():
    mask = PublicStream("alias", "hidden", 4096)
    payload = ': hidden\r\nevent: hidden\r\ndata: {"id":"hidden-id","model":"hidden",\r\ndata: "choices":[{"delta":{"content":"é hidden"}}]}\r\n\r\ndata: {"error":{"message":"hidden"}}\n\ndata: [DONE]\n\n'.encode()
    result = b"".join(mask.feed(bytes([b])) for b in payload)
    assert result.count(b"hidden") == 1
    assert b"alias-id" in result
    assert b"[DONE]" in result
    assert b"hidden" not in public_document(b"hidden", "alias", "hidden", failed=True)
    assert json.loads(public_document(b"not json", "alias", "hidden"))["error"]


async def test_off_preserves_headers_and_model(tmp_path):
    s = await build(tmp_path)
    async with s.caller() as client:
        result = await complete(client)
    assert result.headers["x-router-model"] == "local-model"
    assert result.json()["model"] == "local-model"
    assert result.headers["x-router-engine"]


async def test_portal_permissions_do_not_list_backend_patterns(tmp_path):
    h = await portal(tmp_path)
    protect(h.store)
    config = h.store.config()
    config.account_levels[0].model_patterns = ["local-model"]
    h.store.save(config)
    async with h.activated() as (_, user):
        result = await user.get(ME)
        assert result.json()["level"]["model_patterns"] == []
        assert "local-model" not in result.text
