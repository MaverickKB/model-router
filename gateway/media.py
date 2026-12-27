"""Bound media uploads and keep task selection under endpoint control."""

from __future__ import annotations

import json
import re
from urllib.parse import unquote

from fastapi import HTTPException, Request
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.requests import ClientDisconnect

MEDIA_PATHS = {
    "image_generation": "/images/generations",
    "speech": "/audio/speech",
    "transcription": "/audio/transcriptions",
}


async def bounded_chunks(request, limit):
    size = 0
    try:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413, f"Request exceeds {limit // 1048576} MiB")
            yield chunk
    except ClientDisconnect:
        raise HTTPException(499, "Caller disconnected during upload")


async def transcription_fields(request):
    if (
        request.headers.get("content-type", "").split(";")[0].lower()
        != "multipart/form-data"
    ):
        raise HTTPException(415, "Upload one audio file using multipart/form-data")
    parser = MultiPartParser(
        request.headers,
        bounded_chunks(request, 26 * 1048576),
        max_files=1,
        max_fields=32,
        max_part_size=65536,
    )
    try:
        form = await parser.parse()
    except (MultiPartException, ValueError):
        raise HTTPException(400, "Invalid audio upload")
    try:
        file = form.get("file")
        if not isinstance(file, UploadFile) or not file.size:
            raise HTTPException(400, "Choose an audio file")
        if file.size > 25 * 1048576:
            raise HTTPException(413, "Audio file exceeds 25 MiB")
        fields = {}
        for name, value in form.multi_items():
            if value is file:
                continue
            if (
                name in fields
                or name == "file"
                or not re.fullmatch(r"[a-zA-Z0-9_]{1,64}(\[\])?", name)
            ):
                raise HTTPException(400, "Invalid or duplicate audio option")
            fields[name] = value
        # Never pass local filenames, upload headers or caller credentials to an engine.
        suffix = re.search(r"\.[a-zA-Z0-9]{1,8}$", file.filename or "")
        filename = "audio" + (suffix.group() if suffix else "")
        mime = file.content_type or ""
        if not re.fullmatch(r"audio/[a-zA-Z0-9.+-]+", mime):
            mime = "application/octet-stream"
        request.state.audio_upload = (filename, await file.read(), mime)
        return fields
    finally:
        await form.close()


async def media_payload(request: Request):
    for capability, path in MEDIA_PATHS.items():
        if request.url.path.endswith(path):
            request.state.media_capability = capability
            break
    else:
        raise HTTPException(404)
    if capability == "transcription":
        payload = await transcription_fields(request)
    else:
        raw = bytearray()
        async for chunk in bounded_chunks(request, 1048576):
            raw.extend(chunk)
        try:
            payload = json.loads(raw)
            json.dumps(payload, allow_nan=False, ensure_ascii=False).encode()
        except (ValueError, RecursionError):
            raise HTTPException(400, "Request body must be JSON")
        if not isinstance(payload, dict):
            raise HTTPException(400, "Request body must be a JSON object")
        field = "input" if capability == "speech" else "prompt"
        if not isinstance(payload.get(field), str) or not payload[field].strip():
            raise HTTPException(400, f"Provide {field} as text")
        if capability == "image_generation":
            count = payload.get("n", 1)
            if type(count) is not int or count != 1:
                raise HTTPException(400, "Generate one image per request")
    if (
        payload.get("stream") not in (None, False, "false")
        or payload.get("stream_format") == "sse"
    ):
        raise HTTPException(400, "Media routes support complete responses only")
    payload.pop("stream", None)
    if {"messages", "questions", "tools", "stream_options"} & payload.keys():
        raise HTTPException(400, "Use media options on this endpoint")
    return payload


def media_request_body(request, body):
    if getattr(request.state, "media_capability", None) == "transcription":
        return {"data": body, "files": {"file": request.state.audio_upload}}
    return {"json": body}


def media_response_type(capability, body, content_type, content, alias):
    """Only return the expected output type. A provider's HTML error is never media."""
    mime = content_type.lower().split(";")[0].strip()
    if not content:
        return None
    if capability == "speech":
        if mime == "application/octet-stream" or re.fullmatch(
            r"audio/[a-z0-9.+-]+", mime
        ):
            return mime
        return None
    if capability == "transcription" and body.get("response_format") in {
        "srt",
        "vtt",
        "text",
    }:
        return (
            "text/plain"
            if mime in {"text/plain", "text/vtt", "application/x-subrip"}
            else None
        )
    try:
        document = json.loads(content)
    except (ValueError, RecursionError):
        return None
    if not isinstance(document, dict) or document.get("error"):
        return None
    if capability == "transcription" and isinstance(document.get("text"), str):
        return "application/json"
    if capability == "image_generation":
        images = document.get("data")
        if (
            not isinstance(images, list)
            or len(images) != 1
            or not isinstance(images[0], dict)
        ):
            return None
        image = images[0]
        url = image.get("url")
        encoded = image.get("b64_json")
        if url:
            if not isinstance(url, str) or not url.startswith(("https://", "http://")):
                return None
            # A signed URL cannot be rewritten. Reject a revealing URL before billing.
            if alias and body["model"] in unquote(url):
                return None
        elif not isinstance(encoded, str) or not encoded.strip():
            return None
        return "application/json"
    return None
