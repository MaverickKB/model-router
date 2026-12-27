"""Exercise each operation through HTTP and an isolated serving transport."""

import json
from decimal import Decimal
from email import policy
from email.parser import BytesParser

import httpx
import pytest
from test_account_limits import build, complete

from gateway.accounts.billing import Plan
from gateway.schema import ModelPrice, ModelSettings

SPEECH = "/v1/audio/speech"
ASR = "/v1/audio/transcriptions"
IMAGE = "/v1/images/generations"
SPOKEN = {"model": "private", "input": "Read this", "voice": "reader"}
PICTURE = {"model": "private", "prompt": "A new garden"}


class Provider:
    def __init__(self, capabilities):
        self.capabilities = capabilities
        self.posts = []
        self.probes = []
        self.failures = []
        self.unavailable = False
        self.html = False

    async def handle(self, request):
        if request.method == "OPTIONS":
            self.probes.append(request.url.path)
            if self.unavailable:
                return httpx.Response(404)
            return httpx.Response(405, headers={"Allow": "POST"})
        if request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "local-model",
                            "capabilities": {"text": False, **self.capabilities},
                        }
                    ]
                },
            )
        self.posts.append(request)
        if self.failures:
            return httpx.Response(
                self.failures.pop(0), json={"error": "local-model offline"}
            )
        if self.html:
            return httpx.Response(200, text="<html>wrong service</html>")
        if request.url.path == ASR:
            return httpx.Response(
                200, json={"text": "A transcript", "model": "local-model"}
            )
        if request.url.path == SPEECH:
            return httpx.Response(
                200, content=b"audio\x00\xff", headers={"Content-Type": "audio/mpeg"}
            )
        assert request.url.path == IMAGE
        return httpx.Response(
            200,
            json={
                "data": [{"b64_json": "YWJj"}],
                "model": "local-model",
                "provider": "private host",
            },
        )


async def media_setup(tmp_path, *, fixed=False, **capabilities):
    setup = await build(tmp_path, budget=None)
    provider = Provider(capabilities)
    discovery = setup.app.state.discovery
    http = httpx.AsyncClient(transport=httpx.MockTransport(provider.handle))
    discovery.http = setup.app.state.proxy.http = http
    config = setup.store.config()
    for route in config.routes:
        route.hide_served_model = True
    if fixed:
        for engine in config.engines:
            engine.fixed_catalog = True
            engine.model_settings = {
                "local-model": ModelSettings(capabilities=list(capabilities))
            }
    setup.store.save(config)
    await discovery.refresh()
    return setup, provider


async def test_image_generation_requires_its_own_capability(tmp_path):
    setup, provider = await media_setup(
        tmp_path, vision=True, video=True, coding=True, reasoning=True
    )
    async with setup.caller() as client:
        assert (await client.post(IMAGE, json=PICTURE)).status_code == 400
        assert not provider.posts
        provider.capabilities["image_generation"] = True
        await setup.app.state.discovery.refresh()
        assert (await complete(client)).status_code == 400
        assert (await client.post(IMAGE, json={**PICTURE, "n": 2})).status_code == 400
        assert (
            await client.post(IMAGE, json={**PICTURE, "stream": True})
        ).status_code == 400
        result = await client.post(IMAGE, json=PICTURE)
    assert result.status_code == 200
    assert result.json() == {"model": "private", "data": [{"b64_json": "YWJj"}]}
    assert result.headers["x-router-model"] == "private"
    assert "x-router-engine" not in result.headers
    assert len(provider.posts) == 1
    assert json.loads(provider.posts[0].content) == {**PICTURE, "model": "local-model"}


async def test_audio_file_preserved_after_retry_and_never_saved_in_history(tmp_path):
    setup, provider = await media_setup(tmp_path, transcription=True)
    provider.failures = [503]
    async with setup.caller() as client:
        files = {
            "file": ("private-filename.wav", b"\x00private-audio\xff", "audio/wav")
        }
        fields = {"model": "private", "language": "en"}
        result = await client.post(ASR, files=files, data=fields)
        assert result.status_code == 200, result.text
        assert result.json() == {"model": "private", "text": "A transcript"}
        assert (await client.post(ASR, json=fields)).status_code == 415
        assert (
            await client.post(ASR, files={"model": (None, "private")})
        ).status_code == 400
        duplicate = [
            ("model", (None, "private")),
            ("model", (None, "free")),
            ("file", files["file"]),
        ]
        assert (await client.post(ASR, files=duplicate)).status_code == 400
    assert len(provider.posts) == 2
    for sent in provider.posts:
        assert "authorization" not in sent.headers
        assert b"private-filename" not in sent.content
        header = b"Content-Type: " + sent.headers["content-type"].encode()
        message = BytesParser(policy=policy.default).parsebytes(
            header + b"\r\n\r\n" + sent.content
        )
        parts = {}
        for part in message.iter_parts():
            parts[part.get_param("name", header="content-disposition")] = (
                part.get_payload(decode=True)
            )
        assert parts == {
            "model": b"local-model",
            "language": b"en",
            "file": b"\x00private-audio\xff",
        }
    assert "private-audio" not in str(setup.store.events())


async def test_fixed_local_speech_catalog_and_account_revocation(tmp_path):
    setup, provider = await media_setup(tmp_path, fixed=True, speech=True)
    assert provider.probes == [SPEECH, SPEECH]
    async with setup.caller() as client:
        rows = (await client.get("/v1/models")).json()["data"]
        assert any(m["id"] == "private" and m["serving"] == "speech" for m in rows)
        result = await client.post(SPEECH, json=SPOKEN)
        assert result.status_code == 200
        assert result.content == b"audio\x00\xff"
        assert result.headers["content-type"] == "audio/mpeg"
        assert result.headers["cache-control"] == "no-store"
        config = setup.store.config()
        config.account_levels[0].route_names = ["free"]
        setup.store.save(config)
        assert (await client.post(SPEECH, json=SPOKEN)).status_code == 403
        assert "private" not in (await client.get("/v1/models")).text
        provider.unavailable = True
        await setup.app.state.discovery.refresh()
        assert not (await client.get("/v1/models")).json()["data"]
    assert len(provider.posts) == 1


async def test_account_media_charge_once_for_valid_success_only(tmp_path):
    setup, provider = await media_setup(tmp_path, speech=True)
    account = setup.account["id"]
    billing = setup.app.state.proxy.billing
    config = setup.store.config()
    config.pricing = [
        ModelPrice(
            model_pattern="local-model", prompt_per_million=1, completion_per_million=2
        )
    ]
    setup.store.save(config)
    billing.configure(account, Plan(mode="api"))
    async with setup.caller() as client:
        assert (await client.post(SPEECH, json=SPOKEN)).status_code in {403, 429}
        assert not provider.posts
        config = setup.store.config()
        config.pricing = [
            ModelPrice(
                model_pattern="local-model",
                prompt_per_million=0,
                completion_per_million=0,
                media_fees={"speech": 0.25},
            )
        ]
        setup.store.save(config)
        provider.failures = [400]
        failed = await client.post(SPEECH, json=SPOKEN)
        assert failed.status_code == 400 and "local-model" not in failed.text
        provider.html = True
        assert (await client.post(SPEECH, json=SPOKEN)).status_code == 502
        assert Decimal(billing.summary(account)["balance"]) == 0
        provider.html = False
        provider.failures = [503]
        assert (await client.post(SPEECH, json=SPOKEN)).status_code == 200
    assert len(provider.posts) == 4
    assert not billing.holds
    assert Decimal(billing.summary(account)["balance"]) == Decimal("-0.25")


@pytest.mark.parametrize("path", [IMAGE, SPEECH])
async def test_large_json_rejected_before_forwarding(tmp_path, path):
    setup, provider = await media_setup(tmp_path, image_generation=True, speech=True)
    async with setup.caller() as client:
        result = await client.post(path, content=b"x" * (1048576 + 1))
        assert result.status_code == 413
    assert not provider.posts


async def test_catalog_only_offers_priced_operations_to_billed_callers(tmp_path):
    setup, provider = await media_setup(
        tmp_path, image_generation=True, speech=True, transcription=True
    )
    config = setup.store.config()
    for route in config.routes:
        route.hide_served_model = False
    config.account_levels[0].allow_direct_models = True
    config.pricing = [
        ModelPrice(
            model_pattern="local-model",
            prompt_per_million=1,
            completion_per_million=2,
            media_fees={"image_generation": 0.50, "speech": 0.01},
        )
    ]
    setup.store.save(config)
    setup.app.state.proxy.billing.configure(setup.account["id"], Plan(mode="api"))
    async with setup.caller() as client:
        catalog = (await client.get("/v1/models")).json()["data"]
        entries = {m["id"]: m for m in catalog}
        assert entries["private"]["media_operations"] == ["image_generation", "speech"]
        assert "transcription" not in entries["local-model"]["capabilities"]
        denied = await client.post(
            ASR, data={"model": "local-model"}, files={"file": ("file.wav", b"test")}
        )
        assert denied.status_code == 429
    assert not provider.posts


def test_model_mask_keeps_generated_content_and_removes_provider_details():
    from gateway.media import media_response_type
    from gateway.model_visibility import public_document

    transcript = {
        "text": "I said local-model",
        "segments": [
            {"text": "local-model", "engine": "local-model", "private": "local-model"}
        ],
    }
    result = public_document(
        json.dumps(transcript), "private", "local-model", media="transcription"
    )
    assert json.loads(result) == {
        "text": "I said local-model",
        "segments": [{"text": "local-model"}],
    }
    image = {"data": [{"url": "https://example.test/local-model/image"}]}
    result = media_response_type(
        "image_generation",
        {"model": "local-model"},
        "application/json",
        json.dumps(image),
        "private",
    )
    assert result is None


async def test_recovery_cannot_publish_or_start_a_stream_for_an_unpriced_route(
    tmp_path,
):
    setup = await build(tmp_path, budget=None)
    config = setup.store.config()
    config.account_levels[0].allow_direct_models = True
    config.pricing = [
        ModelPrice(
            model_pattern="different", prompt_per_million=1, completion_per_million=2
        )
    ]
    for route in config.routes:
        route.primary.hosts = ["local-a.test", "local-b.test"]
        route.recovery_seconds = 5
    setup.store.save(config)
    setup.app.state.proxy.billing.configure(setup.account["id"], Plan(mode="api"))
    async with setup.caller() as client:
        catalog = (await client.get("/v1/models")).json()
        assert catalog["data"] == []
        answer = await complete(client, stream=True)
        assert answer.status_code == 429
        assert answer.headers["content-type"] == "application/json"
        assert not setup.fleet.calls
