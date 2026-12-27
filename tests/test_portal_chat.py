"""Portal chat uses session grants, including when the active cookie changes."""

import pytest
from test_portal_api import KEYS, ME, USAGE, build

CHAT = "/api/v1/portal/chat"
HERMES = "/api/v1/portal/hermes"
QUESTION = [{"role": "user", "content": "Private conversation"}]


async def test_chat_uses_only_the_signed_in_account(tmp_path):
    h = await build(tmp_path)
    async with (
        h.activated() as (alice, browser),
        h.activated("bob", "Bob") as (bob, other),
    ):
        key = (await other.post(KEYS, json={"name": "other device"})).json()["key"]
        body = {"account_id": alice["id"], "route": "private", "messages": QUESTION}
        result = await browser.post(
            CHAT, json=body, headers={"Authorization": "Bearer " + key}
        )
        assert result.status_code == 200, result.text
        assert result.json() == {"reply": "ok"}
        assert result.headers["cache-control"] == "no-store"
        first = (await browser.get(ME)).json()
        assert first["keys"] == []
        assert first["devices"]["observed"][0]["via"] == "portal"
        assert first["usage"]["used"] == sum(USAGE.values())
        assert (await other.get(ME)).json()["usage"]["used"] == 0
        assert (await other.post(CHAT, json=body)).status_code == 409
        assert (
            await browser.post(CHAT, json={**body, "account_id": bob["id"]})
        ).status_code == 409
        assert h.fleet.calls == 1


@pytest.mark.parametrize("path", [CHAT, HERMES])
async def test_portal_clients_enforce_origin_session_and_route(tmp_path, path):
    h = await build(tmp_path)
    async with h.activated() as (account, browser), h.browser() as guest:
        body = {"account_id": account["id"], "route": "private"}
        if path == CHAT:
            body["messages"] = QUESTION
        assert (await guest.post(path, json=body)).status_code == 401
        assert (
            await browser.post(
                path, json=body, headers={"origin": "https://other.example.org"}
            )
        ).status_code == 403
        for route in ("local-model", "unknown"):
            assert (
                await browser.post(path, json={**body, "route": route})
            ).status_code == 403
        assert h.fleet.calls == 0


async def test_web_chat_rejects_non_chat_inputs(tmp_path):
    h = await build(tmp_path)
    async with h.activated() as (account, browser):
        body = {"account_id": account["id"], "route": "private", "messages": QUESTION}
        for fields in [
            {"tools": [{}]},
            {"stream": True},
            {"messages": [{"role": "system", "content": "hello"}]},
            {"messages": [{"role": "user", "content": [{"type": "image_url"}]}]},
            {"messages": [{"role": "assistant", "content": "hello"}]},
        ]:
            assert (
                await browser.post(CHAT, json={**body, **fields})
            ).status_code == 422
        assert h.fleet.calls == 0


async def test_hermes_download_uses_public_route_without_credentials(
    tmp_path, monkeypatch
):
    h = await build(tmp_path)
    monkeypatch.setenv("MODEL_ROUTER_PUBLIC_URL", "https://router.example.org/")
    async with h.activated() as (account, browser):
        await browser.post(KEYS, json={"name": "laptop"})
        result = await browser.post(
            HERMES, json={"account_id": account["id"], "route": "private"}
        )
        assert result.status_code == 200
        assert result.headers["cache-control"] == "no-store"
        assert (
            'attachment; filename="config.yaml"'
            == result.headers["content-disposition"]
        )
        assert result.text == (
            "model:\n"
            "  provider: custom\n"
            '  default: "private"\n'
            '  base_url: "https://router.example.org/v1"\n'
            "  key_env: MODEL_ROUTER_API_KEY\n"
        )


async def test_portal_media_uses_session_and_only_supported_inputs(tmp_path):
    import json

    import httpx
    from test_media import Provider

    h = await build(tmp_path)
    provider = Provider(
        {"image_generation": True, "speech": True, "transcription": True}
    )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(provider.handle)
    ) as client:
        h.app.state.discovery.http = h.app.state.proxy.http = client
        await h.app.state.discovery.refresh()
        async with h.activated() as (account, browser):
            headers = {"X-Portal-Account": account["id"], "X-Portal-Route": "private"}
            base = "/api/v1/portal/"
            pic = base + "images/generations"
            assert (await browser.post(pic, json={"prompt": "test"})).status_code == 400
            bad = {**headers, "X-Portal-Account": "another"}
            assert (
                await browser.post(pic, headers=bad, json={"prompt": "test"})
            ).status_code == 409
            assert not provider.posts
            photo = await browser.post(
                pic,
                headers=headers,
                json={"prompt": "garden", "model": "other", "user": "unsafe"},
            )
            assert photo.json() == {"image": "YWJj"}, photo.text
            assert json.loads(provider.posts[-1].content) == {
                "model": "local-model",
                "prompt": "garden",
                "response_format": "b64_json",
            }
            voice = await browser.post(
                base + "audio/speech",
                headers=headers,
                json={"input": "hello", "voice": "reader"},
            )
            assert (
                voice.headers["content-type"] == "audio/mpeg"
                and voice.content == b"audio\x00\xff"
            )
            assert "x-router-model" not in voice.headers
            audio = {"file": ("local-test.wav", b"audio", "audio/wav")}
            text = await browser.post(
                base + "audio/transcriptions", headers=headers, files=audio
            )
            assert text.json() == {"text": "A transcript"}
            assert b"local-test.wav" not in provider.posts[-1].content
            big = {"file": ("big.wav", b"x" * 2097152, "audio/wav")}
            assert (
                await browser.post(
                    base + "audio/transcriptions", headers=headers, files=big
                )
            ).status_code == 413
            assert len(provider.posts) == 3
