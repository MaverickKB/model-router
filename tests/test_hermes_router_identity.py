"""Exercise the Hermes plugin through the middleware contract without installing Hermes."""

import os
import runpy
from pathlib import Path
from types import SimpleNamespace

import pytest

PLUGIN = Path(__file__).resolve().parents[1] / "integrations" / "hermes-router-identity"
register = runpy.run_path(str(PLUGIN / "__init__.py"))["register"]
ORIGIN = "http://router.test:8080"


class Context:
    profile_name = "editor"
    execution = None
    callback = None

    def __init__(self, origins):
        self.origins = origins
        register(self)

    def get_config(self, key, default):
        assert key == "origins"
        return self.origins

    def current_cron_execution(self):
        return self.execution

    def register_middleware(self, kind, callback):
        assert kind == "llm_request"
        self.callback = callback


@pytest.mark.parametrize(
    "origins", [None, [], ORIGIN, ["/"], [ORIGIN + "/v1"], ["bad", None]]
)
def test_requires_explicit_origin_list(origins):
    assert Context(origins).callback is None


@pytest.mark.parametrize(
    "url",
    [
        "",
        "https://router.test:8080/v1",
        "http://router.test/v1",
        "http://router.test:8081/v1",
        "http://router.test.external:8080/v1",
        "http://other@router.test:8080/v1",
        "http://router.test:8080@elsewhere.test/v1",
        "http://router.test:bad/v1",
        "http://router.test:8080\\@elsewhere.test/v1",
        "http://route\nr.test:8080/v1",
    ],
)
def test_other_endpoints_are_untouched(url):
    ctx = Context([ORIGIN])
    assert ctx.callback(request={}, base_url=url) is None


def test_active_session_and_job_are_per_request():
    ctx = Context([ORIGIN, "https://second.test/"])
    ctx.execution = SimpleNamespace(
        profile="worker", job_id="job-1", job_name="Nightly summary"
    )
    request = {
        "model": "auto",
        "extra_headers": {
            "Keep": "yes",
            "x-router-session": "stale",
            "X-Router-Conversation": "aux",
        },
    }
    first = ctx.callback(
        request, base_url=ORIGIN + "/v1", session_id="run-A", platform="cron"
    )
    assert first["request"]["extra_headers"] == {
        "Keep": "yes",
        "X-Router-Caller": "Hermes",
        "X-Router-Platform": "cron",
        "X-Router-Profile": "worker",
        "X-Router-Session": "run-A",
        "X-Router-Job-Id": "job-1",
        "X-Router-Job-Name": "Nightly summary",
        "X-Router-Pid": str(os.getpid()),
    }
    assert first["request"]["model"] == "auto"
    assert request["extra_headers"] == {
        "Keep": "yes",
        "x-router-session": "stale",
        "X-Router-Conversation": "aux",
    }
    ctx.execution = None
    second = ctx.callback(
        first["request"],
        base_url="https://SECOND.test:443/v1",
        platform="cli",
        session_id="run-B",
    )
    headers = second["request"]["extra_headers"]
    assert headers["X-Router-Session"] == "run-B"
    assert headers["X-Router-Profile"] == "editor"
    assert "X-Router-Job-Id" not in headers
    assert "X-Router-Job-Name" not in headers


def test_legacy_cron_id_only_for_scheduler():
    ctx = Context([ORIGIN])
    session = "cron_job_name-2_20260101_120000"
    for platform in ("cron", "cli"):
        result = ctx.callback(
            {}, base_url=ORIGIN, session_id=session, platform=platform
        )
        headers = result["request"]["extra_headers"]
        if platform == "cron":
            assert headers["X-Router-Job-Id"] == "job_name-2"
        else:
            assert "X-Router-Job-Id" not in headers


def test_headers_are_bounded_and_safe():
    ctx = Context([ORIGIN])
    ctx.execution = SimpleNamespace(
        profile="worker", job_id="id", job_name="Hello\r\n\x00☃\x7fJob"
    )
    result = ctx.callback({}, base_url=ORIGIN, session_id="s" * 500, platform="")
    headers = result["request"]["extra_headers"]
    assert headers["X-Router-Job-Name"] == "Hello Job"
    assert len(headers["X-Router-Session"]) == 180
    assert "X-Router-Platform" not in headers
