import json
import os
import socket
import sys

import httpx
import pytest

from gateway import local_caller
from gateway.app import create_app
from gateway.caller_records import caller_id
from gateway.schema import Client, Configuration, Route, Security
from gateway.store import Store


@pytest.mark.asyncio
async def test_same_host_same_key_distinct_workloads_survive_reopen(tmp_path):
    app = create_app(str(tmp_path), background=False)
    policy = Client(name="Shared key")
    store = app.state.store
    store.save(
        Configuration(
            clients=[policy],
            routes=[Route(name="private", require_caller_key=True)],
            security=Security(client_auth_enabled=True),
        )
    )
    key = store.issue_key(policy.id)
    transport = httpx.ASGITransport(app=app, client=("192.0.2.10", 9100))
    headers = {
        "Authorization": f"Bearer {key}",
        "X-Router-Caller": "Hermes",
        "X-Router-Profile": "editor",
        "X-Router-Platform": "cli",
        "X-Router-Session": "session-1",
        "X-Router-Pid": "42",
        "X-Router-Service": "spoof.service",
        "X-Router-Observed-Pid": "666",
        "X-Session-Id": "unrelated-cookie",
    }
    async with httpx.AsyncClient(
        transport=transport, base_url="http://router.test"
    ) as http:
        for session, pid in [
            ("session-1", "42"),
            ("session-1", "53"),
            ("session-2", "53"),
        ]:
            headers["X-Router-Session"] = session
            headers["X-Router-Pid"] = pid
            assert (await http.get("/v1/models", headers=headers)).status_code == 200
        headers["X-Router-Platform"] = "cron"
        headers["X-Router-Job-Id"] = "nightly"
        headers["X-Router-Job-Name"] = "Nightly indexing"
        assert (await http.get("/v1/models", headers=headers)).status_code == 200
        del headers["Authorization"]
        assert (await http.get("/v1/models", headers=headers)).status_code == 401

    callers = Store(str(tmp_path)).callers()
    assert len(callers) == 3
    assert len({c["source_key"] for c in callers}) == 1
    assert "unrelated-cookie" not in json.dumps(callers)
    assert key not in json.dumps(callers)
    for c in callers:
        work = c["workload"]
        assert "service" not in work and "observed_pid" not in work
        if work["platform"] == "cron":
            assert work["job_name"] == "Nightly indexing"
            continue
        assert c["policy_id"] == policy.id
        assert c["name"] == policy.name
        assert work["profile"] == "editor"
        assert work["pid"] == "53"
        assert c["request_count"] == (2 if work["session_id"] == "session-1" else 1)


def test_workload_identity_has_no_port_or_pid_dependency():
    base = {"source_address": "127.0.0.1"}
    a = {"service": "example.service", "observed_pid": "321"}
    b = {"service": "example.service", "observed_pid": "777"}
    assert caller_id(base) == caller_id({**base, "workload": {}})
    assert caller_id(base) != caller_id({**base, "workload": a})
    assert caller_id({**base, "workload": a}) == caller_id({**base, "workload": b})
    b["service"] = "other.service"
    assert caller_id({**base, "workload": a}) != caller_id({**base, "workload": b})


@pytest.mark.asyncio
async def test_ambiguous_and_malformed_metadata_does_not_change_access(tmp_path):
    app = create_app(str(tmp_path), background=False)
    app.state.store.save(Configuration(security=Security(client_auth_enabled=False)))
    transport = httpx.ASGITransport(app=app, client=("192.0.2.10", 9100))
    headers = [
        ("X-Router-Profile", "alpha"),
        ("X-Router-Profile", "beta"),
        ("X-Router-Session", "x" * 181),
        ("X-Router-Pid", "not-a-pid"),
        ("X-Router-Job-Name", "bad\x00name"),
    ]
    async with httpx.AsyncClient(
        transport=transport, base_url="http://router.test"
    ) as http:
        assert (await http.get("/v1/models", headers=headers)).status_code == 200
    assert "workload" not in app.state.store.callers()[0]


@pytest.mark.skipif(
    not sys.platform.startswith("linux"), reason="Linux socket owner lookup"
)
def test_linux_process_evidence_uses_only_the_live_client_socket():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        server = listener.getsockname()
        with socket.create_connection(server) as client:
            endpoint = client.getsockname()
            with listener.accept()[0]:
                info = local_caller.local_caller(endpoint, server)
                assert info["observed_pid"] == str(os.getpid())
                assert set(info) <= {"observed_pid", "process", "service"}
                assert (
                    local_caller.local_caller(("192.0.2.3", endpoint[1]), server) == {}
                )
                assert local_caller.local_caller(endpoint, endpoint) == {}
        assert local_caller.local_caller(endpoint, server) == {}


def test_local_lookup_unavailable_is_an_honest_miss(monkeypatch):
    def unavailable(*args):
        raise PermissionError

    monkeypatch.setattr(local_caller, "_client_socket", unavailable)
    assert local_caller.local_caller(("127.0.0.1", 4000), ("127.0.0.1", 8000)) == {}


@pytest.mark.asyncio
async def test_generation_keeps_exact_caller_evidence_off_the_upstream(
    tmp_path, monkeypatch
):
    from gateway.schema import Engine

    captured = []

    async def upstream(request):
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "local"}]})
        if request.url.path.endswith("/chat/completions"):
            captured.append(request)
            return httpx.Response(
                200, json={"choices": [{"message": {"content": "ok"}}]}
            )
        return httpx.Response(404)

    app = create_app(
        str(tmp_path), background=False, transport=httpx.MockTransport(upstream)
    )
    policy = Client(name="One shared policy", route_names=["auto"])
    app.state.store.save(
        Configuration(
            clients=[policy],
            engines=[Engine(name="Local", base_url="http://local.test/v1")],
            security=Security(client_auth_enabled=False, anonymous_client_id=policy.id),
        )
    )
    await app.state.discovery.refresh()
    transport = httpx.ASGITransport(app=app, client=("192.0.2.10", 9110))
    monkeypatch.setattr(
        "gateway.callers.local_caller",
        lambda *args: {"service": "gateway.service", "observed_pid": "410"},
    )
    async with httpx.AsyncClient(
        transport=transport, base_url="http://router.test"
    ) as client:
        for session in ("one", "two"):
            response = await client.post(
                "/v1/chat/completions",
                headers={
                    "X-Router-Caller": "Hermes",
                    "X-Router-Profile": "worker",
                    "X-Router-Session": session,
                    "X-Router-Pid": "99",
                },
                json={
                    "model": "auto",
                    "messages": [{"role": "user", "content": "test"}],
                },
            )
            assert response.status_code == 200
    assert len(captured) == 2
    for request in captured:
        assert not any(key.startswith("x-router-") for key in request.headers)
    events = Store(str(tmp_path)).events()
    assert len(events) == 2
    for event, session in zip(events, ("two", "one")):
        assert event["status"] == "completed"
        assert event["caller"]["workload"] == {
            "session_id": session,
            "profile": "worker",
            "pid": "99",
            "observed_pid": "410",
            "service": "gateway.service",
        }
