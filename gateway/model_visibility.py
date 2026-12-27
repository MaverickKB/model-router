"""Present the route name to clients while preserving original data for the router."""

import json

# Preserve generated content, tool arguments, typed results and token counts.
# Provider diagnostics are never client output on a masked route.
PRIVATE_FIELDS = {
    "system_fingerprint",
    "backend_fingerprint",
    "provider",
    "engine",
    "engine_id",
    "model_id",
    "model_name",
    "served_model",
    "model_version",
    "model_provider",
    "provider_specific_fields",
    "metadata",
    "timings",
    "backend",
    "deployment",
}
ERROR = {"error": {"message": "The serving endpoint could not complete the request."}}


def clean_metadata(data, alias):
    for field in PRIVATE_FIELDS:
        data.pop(field, None)
    if "model" in data:
        data["model"] = alias


def public_document(raw, alias, served, *, failed=False, media=None):
    if failed:
        return json.dumps(ERROR).encode()
    try:
        value = json.loads(raw)
        if not isinstance(value, dict) or value.get("error"):
            return json.dumps(ERROR).encode()
        # Some engines also place delivery metadata in choices or usage.
        # Leave assistant text, structured results and tool payloads intact.
        clean_metadata(value, alias)
        for choice in value.get("choices") or []:
            if isinstance(choice, dict):
                clean_metadata(choice, alias)
                for key in ("message", "delta"):
                    if isinstance(choice.get(key), dict):
                        clean_metadata(choice[key], alias)
        if isinstance(value.get("usage"), dict):
            clean_metadata(value["usage"], alias)
        if "model" in value or "choices" in value:
            value["model"] = alias
        if isinstance(value.get("id"), str) and served in value["id"]:
            value["id"] = value["id"].replace(served, alias)
        # A transcript or image can contain the served name as actual content.
        # Preserve typed results while stripping provider-supplied diagnostics.
        result_fields = set()
        if media == "transcription":
            result_fields = {"text", "words", "segments"}
        if media == "image_generation":
            result_fields = {"data"}
        for field in result_fields:
            rows = value.get(field)
            if not isinstance(rows, list):
                continue
            for row in rows:
                if isinstance(row, dict):
                    clean_metadata(row, alias)
                    for key in list(row):
                        if key in {
                            "text",
                            "word",
                            "b64_json",
                            "revised_prompt",
                            "url",
                            "model",
                        }:
                            continue
                        if served in key or served in json.dumps(
                            row[key], ensure_ascii=False
                        ):
                            row.pop(key)
        # Suppress nonstandard provider metadata that embeds the served ID.
        for key in list(value):
            if key in result_fields or key in (
                "model",
                "choices",
                "usage",
                "results",
                "answers",
                "output",
                "content",
            ):
                continue
            if served in key or served in json.dumps(value[key], ensure_ascii=False):
                value.pop(key)
        return json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
    except (ValueError, TypeError, RecursionError):
        return json.dumps(ERROR).encode()


class PublicStream:
    """Buffer one SSE event, including fragmented UTF-8 and multiline data."""

    def __init__(self, alias, served, limit):
        self.alias = alias
        self.served = served
        self.limit = limit
        self.pending = bytearray()
        self.data = []
        self.size = 0
        self.skip_lf = False

    def line(self):
        line = bytes(self.pending).removeprefix(b"\xef\xbb\xbf")
        self.pending.clear()
        if line.startswith(b"data:"):
            self.data.append(line[5:].lstrip(b" "))
        elif line.startswith(b":"):
            return b": keep-alive\n"
        elif not line:
            self.size = 0
            if self.data:
                data = b"\n".join(self.data).strip()
                self.data.clear()
                if data == b"[DONE]":
                    return b"data: [DONE]\n\n"
                return (
                    b"data: " + public_document(data, self.alias, self.served) + b"\n\n"
                )
        return b""

    def feed(self, chunk):
        result = bytearray()
        for byte in chunk:
            if self.skip_lf and byte == 10:
                self.skip_lf = False
                continue
            self.skip_lf = byte == 13
            self.size += 1
            if self.size > self.limit:
                raise ValueError("Oversized stream event")
            if byte in (10, 13):
                result.extend(self.line())
            else:
                self.pending.append(byte)
        return bytes(result)

    def flush(self):
        return self.feed(b"\n\n")
