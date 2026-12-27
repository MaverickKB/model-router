"""Exercise the public inference path, stored service totals and client downloads."""

import time

import pytest
from test_account_limits import build, complete
from test_portal_api import build as portal_build

from gateway.accounts.billing import Plan
from gateway.routing import decide
from gateway.schema import (
    AccountLevel,
    Client,
    Configuration,
    Engine,
    ModelPrice,
    Security,
    Selector,
)
from gateway.store import Conflict
from gateway.usage_report import caller_report


async def test_legacy_shared_and_machine_access_and_optional_private_auto(tmp_path):
    shared = Client(name="Shared", route_names=["auto"])
    machine = Client(name="Office", route_names=["auto"], kind="machine")
    s = await build(tmp_path, clients=[shared, machine])
    config = s.store.config()
    config.security.anonymous_client_id = shared.id
    route = config.routes[0]
    route.name = "auto"
    route.recovery_seconds = None
    config = s.store.save(config)
    key = s.store.issue_key(machine.id)
    async with s.caller(False) as external:
        assert (await complete(external, "auto")).status_code == 200
        config.routes[0].internal_free_only = True
        s.store.save(config)
        assert (await complete(external, "auto")).status_code == 403
        assert not (await external.get("/v1/models")).json()["data"]
    for source in [
        "127.0.0.1",
        "10.1.1.1",
        "172.29.1.1",
        "192.168.2.1",
        "100.64.0.5",
        "::ffff:100.115.0.1",
        "fd7a:115c:a1e0::2",
    ]:
        async with s.caller("dummy", address=source) as local:
            assert (await complete(local, "auto")).status_code == 200
            local.headers["X-Forwarded-For"] = "10.1.1.9"
            assert (await complete(local, "auto")).status_code == 403
    async with s.caller(key) as keyed:
        assert (await complete(keyed, "auto")).status_code == 200
    assert not s.store.has_billing_plan(s.account["id"])


async def test_key_only_customer_service_records_are_separate(tmp_path):
    customers = [
        Client(name=name, kind="service", route_names=["private"])
        for name in ["North", "South"]
    ]
    s = await build(tmp_path, clients=customers)
    async with s.caller(False) as guest:
        assert (await complete(guest)).status_code == 403
    for n, customer in enumerate(customers):
        async with s.caller(s.store.issue_key(customer.id)) as app:
            for _ in range(n + 1):
                assert (await complete(app)).status_code == 200
            assert (await app.get("/api/v1/portal/me")).status_code == 401
    report = caller_report(s.store, s.store.config(), time.time())
    assert [entry["all_time"]["total_tokens"] for entry in report["services"]] == [
        42,
        84,
    ]
    with pytest.raises(ValueError):
        Configuration(
            clients=customers, security=Security(anonymous_client_id=customers[0].id)
        )
    with pytest.raises(ValueError):
        Client(name="Office", kind="service", allow_network_auth=True)


async def test_paid_cloud_rechecks_agreement_for_each_path(tmp_path):
    s = await build(tmp_path, budget=None)
    config = s.store.config()
    first, second = config.engines
    level = config.account_levels[0]
    level.allow_cloud = True
    level.allow_direct_models = True
    for engine in config.engines:
        engine.kind = "cloud"
        s.store.set_secret(engine.id, "fixture")
    route = config.routes[1]
    route.primary = Selector(kind="cloud", engine_ids=[first.id])
    route.fallback = Selector(kind="cloud", engine_ids=[second.id])
    config.pricing = [
        ModelPrice(model_pattern="*", prompt_per_million=1, completion_per_million=1)
    ]
    config = s.store.save(config)
    await s.app.state.discovery.refresh()
    async with s.caller() as http:
        assert (await complete(http)).status_code == 200
        s.app.state.proxy.billing.configure(s.account["id"], Plan(mode="api"))
        assert (await complete(http)).status_code == 403
        assert (await complete(http, "local-model")).status_code == 403
        assert not (await http.get("/v1/models")).json()["data"]
        first.resale_agreement = "https://vendor.example.org/terms"
        first.resale_models = ["different-model"]
        config.engines[0] = first
        config = s.store.save(config)
        assert (await complete(http)).status_code == 403
        config.engines[0].resale_models = ["local-model"]
        config = s.store.save(config)
        assert (await complete(http)).status_code == 200
        s.fleet.statuses = [503]
        assert (await complete(http)).status_code >= 500
        assert len(s.fleet.calls) == 3
        assert all(host == "local-a.test" for host, body in s.fleet.calls)
        with pytest.raises(Conflict):
            s.store.set_secret(first.id, "different")
        config.engines[0].base_url = "https://other.example.org/v1"
        with pytest.raises(ValueError):
            s.store.save(config)
    with pytest.raises(ValueError):
        Engine(
            name="Personal",
            base_url="https://example.org",
            kind="cloud",
            credential_type="codex_oauth",
            resale_agreement=first.resale_agreement,
            resale_models=["local-model"],
        )


async def test_task_load_skill_capacity_and_input_requirements(tmp_path):
    s = await build(tmp_path)
    config = s.store.config()
    config.routes[0].strategy = "task_load"
    client = Client(name="Chat", route_names=["free"])
    engines = s.app.state.discovery.views()
    ordinary, specialist = engines
    specialist["models"][0]["capabilities"] = ["text", "coding", "vision"]
    specialist["max_inflight"] = 10
    specialist["inflight"] = 2

    def route(content):
        payload = {"model": "free", "messages": [{"role": "user", "content": content}]}
        return decide(config, engines, client, payload)

    assert (
        route("Please debug my code")["candidates"][0]["engine_id"] == specialist["id"]
    )
    assert route("Write a poem")["candidates"][0]["engine_id"] == ordinary["id"]
    specialist["inflight"] = 9
    assert route("Please debug my code")["candidates"][0]["engine_id"] == ordinary["id"]
    assert (
        route([{"type": "image_url"}])["candidates"][0]["engine_id"] == specialist["id"]
    )
    assert route([{"type": "video_url"}])["status"] == 400
    ordinary["models"][0]["capabilities"].append("video")
    assert (
        route([{"type": "video_url"}])["candidates"][0]["engine_id"] == ordinary["id"]
    )


async def test_desktop_packages_require_session_and_known_filename(tmp_path):
    setup = await portal_build(tmp_path)
    path = "/api/v1/portal/downloads"
    async with setup.browser() as guest, setup.activated() as (_, browser):
        assert (await guest.get(path)).status_code == 401
        assert (await browser.get(path)).json()["files"] == []
        directory = setup.app.state.store.directory / "downloads"
        directory.mkdir()
        (directory / "router-desktop-windows-x64.zip").write_bytes(b"example")
        (directory / "other.zip").write_bytes(b"hidden")
        files = (await browser.get(path)).json()["files"]
        assert len(files) == 1
        assert (await guest.get(files[0]["url"])).status_code == 401
        assert (await browser.get(files[0]["url"])).content == b"example"
        assert (await browser.get(path + "/other.zip")).status_code == 404


async def test_desktop_auth_excludes_shared_service_and_unverified_keys(tmp_path):
    service = Client(name="Support", kind="service", route_names=["private"])
    s = await build(tmp_path, clients=[service])
    path = "/v1/account/client"
    for key in [False, "placeholder", s.store.issue_key(service.id)]:
        async with s.caller(key) as caller:
            assert (await caller.get(path)).status_code == 401
    key, _ = s.store.create_account_key(s.account["id"], "desktop")
    seen = set()
    for credential in [s.key, key]:
        async with s.caller(credential) as client:
            response = await client.get(path)
            assert response.status_code == 200
            assert "no-store" in response.headers["cache-control"]
            assert credential not in response.text
            data = response.json()
            assert data["account_id"] == s.account["id"]
            assert data["authenticated"] and data["routes"] == [
                "free",
                "private",
                "defaulted",
            ]
            seen.add(data["key_id"])
    assert len(seen) == 2


async def test_closed_internal_level_preserves_existing_members(tmp_path):
    s = await build(tmp_path, budget=None, max_concurrency=None)
    config = s.store.config()
    owner = config.account_levels[0]
    owner.closed_to_new = True
    vip = AccountLevel(name="VIP", access_type="vip")
    config.account_levels.append(vip)
    s.store.save(config)
    with pytest.raises(ValueError, match="closed"):
        s.store.create_account("guest", "Guest", owner.id)
    guest = s.store.create_account("guest", "Guest", vip.id)
    with pytest.raises(ValueError, match="closed"):
        s.store.update_account(guest["id"], level_id=owner.id)
    s.store.update_account(s.account["id"], level_id=owner.id, name="Owner")
    async with s.caller() as client:
        assert (await complete(client)).status_code == 200
