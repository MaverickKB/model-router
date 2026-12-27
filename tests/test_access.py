"""Exercise the public inference path, stored service totals and client downloads."""

import asyncio
import io
import json
import time
import zipfile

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


@pytest.mark.parametrize(
    ("name", "folder"),
    [
        ("desktop-windows.zip", ""),
        ("router-desktop-windows-x64.zip", "Router Desktop-win32-x64/"),
    ],
)
async def test_desktop_packages_require_session_and_known_filename(
    tmp_path, monkeypatch, name, folder
):
    setup = await portal_build(tmp_path)
    path = "/api/v1/portal/downloads"
    enroll = "/v1/account/enroll"
    async with (
        setup.browser(origin=None) as guest,
        setup.activated() as (account, browser),
    ):
        assert (await guest.get(path)).status_code == 401
        assert (await browser.get(path)).json()["files"] == []
        directory = setup.store.directory / "downloads"
        directory.mkdir()
        with zipfile.ZipFile(directory / name, "w") as archive:
            archive.writestr(folder + "app.exe", b"example")
        (directory / "other.zip").write_bytes(b"hidden")
        files = (await browser.get(path)).json()["files"]
        assert len(files) == 1
        url = files[0]["url"]
        body = {"account_id": account["id"], "route": "private"}
        assert (await guest.get(url)).status_code == 401
        assert (await guest.post(url, json=body)).status_code in (401, 403)
        assert (await browser.get(url)).status_code == 405
        assert (await browser.post(path + "/other.zip", json=body)).status_code == 404
        wrong = dict(body, account_id="other")
        assert (await browser.post(url, json=wrong)).status_code == 409
        unknown = dict(body, route="missing")
        assert (await browser.post(url, json=unknown)).status_code == 409
        monkeypatch.setenv("MODEL_ROUTER_PUBLIC_URL", "https://router.example.org")

        listing = (await browser.get(path)).json()
        assert listing["desktop_base_url"] == "https://router.example.org/v1"

        async def download():
            response = await browser.post(url, json=body)
            assert response.status_code == 200, response.text[:150]
            assert "no-store" in response.headers["cache-control"]
            with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
                assert archive.read(folder + "app.exe") == b"example"
                data = json.loads(archive.read(folder + "router-setup.json"))
            assert data["route"] == "private"
            assert data["base_url"] == "https://router.example.org/v1"
            assert time.time() < data["expires_at"] <= time.time() + 1800
            assert "mru_" not in json.dumps(data)
            assert data["setup_key"] not in setup.dump()
            return {"setup_key": data["setup_key"]}

        first = await download()
        second = await download()
        assert (await guest.post(enroll, json=first)).status_code == 410
        assert (await browser.post(enroll, json=second)).status_code == 403
        results = await asyncio.gather(
            guest.post(enroll, json=second), guest.post(enroll, json=second)
        )
        assert sorted(r.status_code for r in results) == [200, 410]
        success = next(r for r in results if r.status_code == 200)
        assert success.json()["account_id"] == account["id"]
        async with setup.caller(success.json()["key"]) as client:
            assert (await client.get("/v1/account/client")).status_code == 200
        third = await download()
        await browser.post("/api/v1/portal/logout")
        assert (await guest.post(enroll, json=third)).status_code == 410
        with zipfile.ZipFile(directory / name) as archive:
            assert archive.namelist() == [folder + "app.exe"]


async def test_desktop_setup_expires_and_never_trusts_a_supplied_host(
    tmp_path, monkeypatch
):
    setup = await portal_build(tmp_path)
    path = "/api/v1/portal/downloads/router-desktop-mac-arm64.zip"
    directory = setup.store.directory / "downloads"
    directory.mkdir()
    with zipfile.ZipFile(directory / path.split("/")[-1], "w") as archive:
        archive.writestr("Example.app/test", b"example")
    monkeypatch.delenv("MODEL_ROUTER_PUBLIC_URL", raising=False)
    async with (
        setup.activated() as (account, browser),
        setup.browser(origin=None) as app,
    ):
        body = {"account_id": account["id"], "route": "private"}
        response = await browser.post(path, json=body)
        assert response.status_code == 409
        monkeypatch.setenv("MODEL_ROUTER_PUBLIC_URL", "https://router.example.org")
        response = await browser.post(path, json=body)
        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            token = json.loads(archive.read("router-setup.json"))["setup_key"]
        with setup.store.db:
            setup.store.db.execute("UPDATE desktop_setups SET expires=0")
        expired = await app.post("/v1/account/enroll", json={"setup_key": token})
        assert expired.status_code == 410
        assert (
            await app.post("/v1/account/enroll", content=b"x" * 8193)
        ).status_code == 413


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
