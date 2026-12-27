"""Chat and credential-free client setup for the current portal account."""

from __future__ import annotations

import json
from typing import Literal
from urllib.parse import unquote, urlsplit

from fastapi import HTTPException, Request, Response
from pydantic import Field, field_validator

from ..media import media_payload
from ..routing import matches
from ..schema import Record
from .principal import level_for


class ClientSetup(Record):
    account_id: str = Field(min_length=1, max_length=64)
    route: str = Field(min_length=1, max_length=100)


class Message(Record):
    role: Literal["assistant", "user"]
    content: str = Field(min_length=1, max_length=65536)


class Conversation(ClientSetup):
    messages: list[Message] = Field(min_length=1, max_length=101)

    @field_validator("messages")
    @classmethod
    def conversation_order(cls, messages):
        expected = "user"
        for message in messages:
            if message.role != expected or not message.content.strip():
                raise ValueError("Alternate messages from you and the assistant")
            expected = "assistant" if expected == "user" else "user"
        if messages[-1].role != "user":
            raise ValueError("Finish with your question")
        return messages


def hermes_config(base_url: str, route: str) -> str:
    endpoint = urlsplit(base_url)
    if (
        endpoint.scheme not in {"https", "http"}
        or not endpoint.hostname
        or endpoint.username is not None
        or endpoint.query
        or endpoint.fragment
    ):
        raise HTTPException(
            409, "Ask the administrator to check the router's public URL."
        )
    # JSON string literals quote YAML control characters and scalar keywords.
    return (
        "model:\n"
        "  provider: custom\n"
        f"  default: {json.dumps(route, ensure_ascii=False)}\n"
        f"  base_url: {json.dumps(base_url + '/v1', ensure_ascii=False)}\n"
        "  key_env: MODEL_ROUTER_API_KEY\n"
    )


def add_portal_clients(router, store, portal, proxy, identify_caller, public_url):
    async def check_route(request: Request, body: ClientSetup):
        account = await portal.require_account(request, True)
        if account["id"] != body.account_id:
            raise HTTPException(
                409, "Your signed-in account changed. Refresh this page."
            )
        config = store.config()
        level = level_for(config, account["level_id"])
        if level and matches(body.route, level.route_names):
            for route in config.routes:
                if route.enabled and route.name == body.route:
                    return account["id"]
        raise HTTPException(403, "This route is unavailable to your account.")

    @router.post("/hermes")
    async def setup(request: Request, body: ClientSetup):
        await check_route(request, body)
        return Response(
            hermes_config(public_url(request), body.route),
            media_type="application/yaml",
            headers={
                "Content-Disposition": 'attachment; filename="config.yaml"',
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )

    async def client_for(request: Request, body: ClientSetup):
        request.state.portal_account_id = await check_route(request, body)
        client = await identify_caller(request)
        if (
            getattr(request.state, "account_id", None)
            != request.state.portal_account_id
        ):
            raise HTTPException(403, "Account access was removed.")
        return client

    async def dispatch(request, payload, client):
        response = await proxy.dispatch_connected(request, payload, client)
        # Keep diagnostics and provider-specific response data out of the portal.
        if response.status_code == 429:
            raise HTTPException(
                429, "A usage limit was reached. Check Usage and billing."
            )
        if response.status_code >= 400:
            raise HTTPException(
                response.status_code,
                "This route could not answer. Check access or try again.",
            )
        return response

    @router.post("/images/generations")
    @router.post("/audio/speech")
    @router.post("/audio/transcriptions")
    async def media(request: Request):
        account = request.headers.get("x-portal-account", "")
        route = unquote(request.headers.get("x-portal-route", ""))
        if not 0 < len(account) <= 64 or not 0 < len(route) <= 100:
            raise HTTPException(400, "Select an account and route.")
        client = await client_for(request, ClientSetup(account_id=account, route=route))
        fields = await media_payload(request)
        operation = request.state.media_capability
        payload = {"model": route}
        if operation == "image_generation":
            payload["prompt"] = fields["prompt"]
            payload["response_format"] = "b64_json"
        elif operation == "speech":
            payload["input"] = fields["input"]
            voice = fields.get("voice")
            if not isinstance(voice, str) or not 1 <= len(voice.strip()) <= 100:
                raise HTTPException(400, "Enter the voice name for this route.")
            payload["voice"] = voice.strip()
        # The transcription upload is held in request.state by media_payload.
        response = await dispatch(request, payload, client)
        if operation == "speech":
            return Response(
                response.body,
                media_type=response.headers["content-type"],
                headers={
                    "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff",
                },
            )
        result = json.loads(response.body)
        if operation == "transcription":
            return {"text": result["text"]}
        image = result["data"][0]
        if image.get("b64_json"):
            return {"image": image["b64_json"]}
        url = image.get("url", "")
        if url.startswith("https://"):
            return {"url": url}
        raise HTTPException(502, "This route returned an insecure image link.")

    @router.post("/chat")
    async def chat(request: Request, body: Conversation):
        client = await client_for(request, body)
        payload = {
            "model": body.route,
            "messages": [message.model_dump() for message in body.messages],
            "stream": False,
        }
        response = await dispatch(request, payload, client)
        try:
            reply = json.loads(response.body)["choices"][0]["message"]["content"]
        except (ValueError, TypeError, KeyError, IndexError):
            reply = None
        if not isinstance(reply, str) or not reply.strip():
            raise HTTPException(502, "The route returned no text. Try another route.")
        return {"reply": reply}
