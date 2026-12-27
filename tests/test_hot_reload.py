"""Exercise listener inheritance with a real router and an isolated streaming engine."""

import os
import signal
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest

from gateway.schema import Client, Configuration, Engine, Route
from gateway.store import Store


def wait_for_generation(http, process, previous=None):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        assert process.poll() is None
        try:
            result = http.get("/api/v1/reload").raise_for_status().json()
            if result["generation"] != previous:
                return result["generation"]
        except httpx.TransportError:
            if previous:
                raise
        time.sleep(0.1)
    pytest.fail("Router generation did not change")


@pytest.mark.skipif(os.name != "posix", reason="POSIX listener handoff")
def test_reload_during_stream(tmp_path):
    release = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"data":[{"id":"fixture"}]}')

        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            self.wfile.write(b'data: {"choices":[{"delta":{"content":"first"}}]}\n\n')
            release.wait(15)
            self.wfile.write(b'data: {"choices":[{"delta":{"content":"last"}}]}\n\ndata: [DONE]\n\n')

    backend = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    engine = Engine(name="Test", base_url=f"http://127.0.0.1:{backend.server_port}/v1")
    caller = Client(name="Test")
    store = Store(str(tmp_path))
    store.save(Configuration(engines=[engine], clients=[caller], routes=[Route(name="auto")]))
    key = store.issue_key(caller.id)
    store.db.close()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    env = dict(os.environ, MODEL_ROUTER_STATE=str(tmp_path), MODEL_ROUTER_DISCOVERY_WORKER="external")
    threading.Thread(target=backend.serve_forever, daemon=True).start()
    process = subprocess.Popen([sys.executable, "-m", "gateway.serve", "--port", str(port)], env=env)
    try:
        with httpx.Client(base_url=url, timeout=15, trust_env=False) as http:
            first = wait_for_generation(http, process)
            assert http.post("/api/v1/reload").status_code == 403
            payload = {"model": "auto", "messages": [], "stream": True}
            headers = {"Authorization": "Bearer " + key}
            with http.stream("POST", "/v1/chat/completions", headers=headers, json=payload) as response:
                assert response.status_code == 200
                lines = response.iter_lines()
                assert "first" in next(lines)
                result = http.post("/api/v1/reload", headers={"Origin": url})
                assert result.status_code == 202
                time.sleep(0.4)
                assert http.get("/api/v1/reload").json() == {
                    "enabled": True, "pending": True, "generation": first,
                }
                release.set()
                tail = list(lines)
                assert sum("last" in line for line in tail) == 1
                assert tail.count("data: [DONE]") == 1
            second = wait_for_generation(http, process, first)
            # A connection with incomplete headers has no ASGI task yet.
            # A reload must preserve the request all the way to its response.
            with socket.create_connection(("127.0.0.1", port), timeout=5) as peer:
                peer.sendall(b"GET /api/v1/reload HTTP/1.1\r\nHost: localhost\r\n")
                process.send_signal(signal.SIGHUP)
                time.sleep(0.4)
                pending = http.get("/api/v1/reload")
                assert pending.json()["generation"] == second
                assert pending.json()["pending"]
                assert pending.headers["connection"] == "close"
                peer.sendall(b"\r\n")
                assert peer.recv(1024).startswith(b"HTTP/1.1 200")
            wait_for_generation(http, process, second)
            rows = http.get("/api/v1/state").json()["events"]
            assert len(rows) == 1
            assert rows[0]["status"] == "completed"
    finally:
        release.set()
        process.terminate()
        process.wait(timeout=15)
        backend.shutdown()
        backend.server_close()


def test_shutdown_skips_queued_hostname_lookups(tmp_path, monkeypatch):
    import asyncio

    from gateway.app import create_app

    monkeypatch.setenv("MODEL_ROUTER_DISCOVERY_WORKER", "external")
    started = threading.Event()
    release = threading.Event()
    lookups = []

    def lookup(argv):
        if "status" in argv:
            return b""
        lookups.append(argv)
        started.set()
        release.wait(5)
        return b""

    async def close_during_refresh():
        app = create_app(str(tmp_path))
        store = app.state.store
        store.recent_source_addresses = lambda: ["192.0.2.1", "192.0.2.2"]
        store.source_names.runner = lookup
        try:
            async with app.router.lifespan_context(app):
                assert await asyncio.to_thread(started.wait, 5)
        finally:
            release.set()

    # asyncio.run waits for executor threads exactly as the server does.
    asyncio.run(close_during_refresh())
    assert len(lookups) == 1
