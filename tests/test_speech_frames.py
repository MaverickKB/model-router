"""Actual Delivery/ASGI regressions for the observed paid transport boundary."""
import asyncio
import base64
import json
import time

import pytest
from test_speech import WORDS, Provider, Socket, audio, connected, make_router
from test_transport import serving
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

from gateway import speech


def provider_frame(pcm):
    return json.dumps(audio(pcm), separators=(",", ":"))


@pytest.mark.parametrize("length", [52848, 98304, 196580])
async def test_large_provider_frames_rechunk_without_loss_or_replay(tmp_path, length):
    pcm = b"".join((i % 65536).to_bytes(2, "little") for i in range(length // 2))
    raw = provider_frame(pcm)
    if length == 52848:
        assert len(raw.encode()) == 70497
    assert 65536 < len(raw.encode()) <= 262144
    app, engine, _, key, provider, _ = await make_router(
        tmp_path, Provider([raw, {"type": "audio.done"}]))
    ws, _ = await connected(app, key)
    await ws.send({"type": "text.delta", "delta": WORDS})
    await ws.send({"type": "text.done"})
    parts = []
    for _ in range(32):
        frame = await ws.next()
        if frame["type"] == "audio.done":
            assert frame["heard"] is False
            break
        assert frame["type"] == "audio.delta"
        part = base64.b64decode(frame["delta"], validate=True)
        assert 0 < len(part) <= 12288 and len(part) % 2 == 0
        assert len(json.dumps(frame).encode()) <= 65536
        parts.append(part)
    else:
        pytest.fail("Bounded delivery did not terminate")
    assert b"".join(parts) == pcm
    assert len(parts) == (length + 12287) // 12288
    await ws.close()
    assert provider.closed == len(provider.calls) == 1
    assert app.state.discovery.observation(engine.id).inflight == 0
    await app.state.proxy.http.aclose()


async def test_provider_cap_plus_one_fails_privately_with_circuit_and_release(tmp_path):
    raw = provider_frame(b"\0" * 196584)
    assert len(raw.encode()) == 262145
    app, engine, _, key, provider, _ = await make_router(tmp_path, Provider([raw]))
    ws, _ = await connected(app, key)
    await ws.send({"type": "text.delta", "delta": WORDS})
    await ws.send({"type": "text.done"})
    assert await ws.next() == {"type": "error", "code": "invalid_provider_frame",
                              "partial": False, "heard": False}
    await ws.close()
    observation = app.state.discovery.observation(engine.id)
    assert observation.inflight == 0 and observation.circuit_until > time.time()
    assert provider.closed == len(provider.calls) == 1
    await app.state.proxy.http.aclose()


@pytest.mark.parametrize("length,code", [(65536, "invalid_control"), (65537, "invalid_frame")])
async def test_client_limit_unchanged_and_no_control_forwarded(tmp_path, length, code):
    prefix, suffix = '{"type":"text.done","padding":"', '"}'
    raw = prefix + "x" * (length - len(prefix) - len(suffix)) + suffix
    assert len(raw.encode()) == length
    app, engine, _, key, provider, _ = await make_router(tmp_path)
    ws, _ = await connected(app, key)
    await ws.input.put({"type": "websocket.receive", "text": raw})
    assert await ws.next() == {"type": "error", "code": code,
                              "partial": False, "heard": False}
    await ws.close()
    observation = app.state.discovery.observation(engine.id)
    assert not provider.sent and provider.closed == 1
    assert observation.inflight == 0 and observation.circuit_until == 0
    await app.state.proxy.http.aclose()


async def test_actual_delivery_rechecks_stop_between_pcm_chunks():
    raw = provider_frame(b"\x01\0" * 50000)
    emitted = []
    class Upstream:
        async def recv(self):
            return raw
    class Sink:
        async def send_json(self, frame):
            emitted.append(base64.b64decode(frame["delta"], validate=True))
            delivery.stopped = True
    async def authorize():
        return None
    delivery = speech.Delivery(Sink(), Upstream(), authorize)
    delivery.first_text.set()
    assert await delivery.audio() == "cancelled"
    assert emitted == [b"\x01\0" * 6144]
    assert delivery.emitted == 12288 and delivery.pcm == 100000
    assert delivery.completed is False


async def test_actual_asgi_cancel_during_rechunk_releases_and_discards(tmp_path):
    stalled = asyncio.Event()
    class PausedOutput(asyncio.Queue):
        chunks = 0
        async def put(self, value):
            if value["type"] == "websocket.send":
                frame = json.loads(value["text"])
                if frame["type"] == "audio.delta":
                    self.chunks += 1
                    if self.chunks == 2:
                        stalled.set()
                        await asyncio.Event().wait()
            await super().put(value)
    provider = Provider([provider_frame(b"\x01\0" * 50000), {"type": "audio.done"}])
    app, engine, _, key, provider, _ = await make_router(tmp_path, provider)
    ws = Socket(app, key)
    ws.output = PausedOutput(maxsize=16)
    assert (await ws.start())["type"] == "websocket.accept"
    assert (await ws.next())["type"] == "route.bound"
    await ws.send({"type": "text.delta", "delta": WORDS})
    await ws.send({"type": "text.done"})
    assert len(base64.b64decode((await ws.next())["delta"])) == 12288
    await asyncio.wait_for(stalled.wait(), 3)
    await ws.send({"type": "text.clear"})
    assert await ws.next() == {"type": "audio.clear", "provider_acknowledged": False,
                              "transport": "closed"}
    assert (await ws.next())["type"] == "websocket.close"
    await ws.close()
    assert provider.closed == len(provider.calls) == 1
    assert app.state.discovery.observation(engine.id).inflight == 0
    await app.state.proxy.http.aclose()


async def test_custom_speech_route_delivers_odd_provider_frames(tmp_path, monkeypatch):
    monkeypatch.setenv("MODEL_ROUTER_SPEECH_ROUTE", "reading")
    monkeypatch.setenv("MODEL_ROUTER_SPEECH_VOICE", "reader")
    pcm = b"".join((i % 65536).to_bytes(2, "little") for i in range(75576))
    provider = Provider([provider_frame(pcm[:98305]), provider_frame(pcm[98305:]),
                         {"type": "audio.done"}])
    app, engine, _, key, provider, _ = await make_router(
        tmp_path, provider, route_name="reading", voice="reader"
    )
    headers = {"Authorization": f"Bearer {key}"}
    async with serving(app) as url:
        base = url.replace("http://", "ws://") + "/v1/audio/speech?"
        audio_options = "&language=en&codec=pcm&sample_rate=24000"
        invalid = base + "model=reading&voice=narrator" + audio_options
        with pytest.raises(InvalidStatus) as denied:
            async with connect(invalid, additional_headers=headers, proxy=None):
                pytest.fail("Unexpected voice alias accepted")
        assert denied.value.response.status_code == 403
        assert not provider.calls

        valid = base + "model=reading&voice=reader" + audio_options
        async with connect(
            valid, additional_headers=headers, proxy=None, max_size=65536, max_queue=4
        ) as ws:
            bound = json.loads(await asyncio.wait_for(ws.recv(), 3))
            assert bound["route"] == "reading"
            assert bound["voice"] == "reader"
            assert bound["provider_voice"] == "rex"
            await ws.send(json.dumps({"type": "text.delta", "delta": WORDS}))
            await ws.send(json.dumps({"type": "text.done"}))
            chunks = []
            async with asyncio.timeout(5):
                while True:
                    frame = json.loads(await ws.recv())
                    if frame["type"] == "audio.done":
                        break
                    assert frame["type"] == "audio.delta"
                    part = base64.b64decode(frame["delta"], validate=True)
                    assert 0 < len(part) <= 12288 and len(part) % 2 == 0
                    chunks.append(part)
            assert b"".join(chunks) == pcm
    assert provider.closed == len(provider.calls) == 1
    assert app.state.discovery.observation(engine.id).inflight == 0
