"""Recognize prefill, failure and completion in OpenAI event streams."""

import json

LINE_LIMIT = 4096


class StreamOpening:
    """Inspect only the first SSE field, before committing a recovery attempt."""

    def __init__(self):
        self.pending = bytearray()
        self.started = False
        self.restarting = False

    @property
    def comments_only(self) -> bool:
        if self.started:
            return False
        line = self.pending.removeprefix(b"\xef\xbb\xbf")
        return not line or line.startswith(b":")

    def feed(self, chunk: bytes) -> bytes:
        if self.started:
            return chunk
        # The router sends its own heartbeats while the model is prefilling.
        # Hold at most one short line, even with fragmented or malformed SSE.
        for index, value in enumerate(chunk):
            if len(self.pending) >= LINE_LIMIT:
                break
            if value not in (10, 13):
                self.pending.append(value)
                continue
            if self.comments_only:
                self.pending.clear()
                continue
            line = self.pending.removeprefix(b"\xef\xbb\xbf")
            if restart_notice(stream_error(line)):
                self.restarting = True
                return b""
            break
        else:
            return b""
        self.started = True
        opening = bytes(self.pending) + chunk[index:]
        self.pending.clear()
        return opening


def stream_error(line: bytes) -> dict | None:
    if not line.startswith(b"data:") or b'"error"' not in line:
        return None
    try:
        event = json.loads(line[5:])
    except (ValueError, RecursionError):
        return None
    if not isinstance(event, dict) or set(event) != {"error"}:
        return None
    error = event["error"]
    return error if isinstance(error, dict) else None


def restart_notice(error: dict | None) -> bool:
    if not error or error.get("type") != "server_error":
        return False
    if error.get("code") is not None:
        return error["code"] == "server_restarting"
    # TensorFold's open-stream shutdown frame omits its HTTP error code.
    return error.get("message") == "server restarting: retry shortly"


class CompletionMarker:
    """A terminal event has exactly one data field containing ``[DONE]``."""

    _LINE_LIMIT = LINE_LIMIT

    def __init__(self):
        self.complete = False
        self.failed = False
        self._line = bytearray()
        self._overflow = False
        self._after_cr = False
        self._first_line = True
        self._data_fields = 0
        self._terminal_data = False

    def feed(self, chunk: bytes) -> None:
        for value in chunk:
            if self.complete:
                return
            if self._after_cr:
                self._after_cr = False
                if value == 10:
                    continue
            if value in (10, 13):
                self._finish_line()
                self._after_cr = value == 13
            elif len(self._line) < self._LINE_LIMIT:
                self._line.append(value)
            else:
                self._overflow = True

    def _finish_line(self) -> None:
        line = bytes(self._line)
        if self._first_line:
            line = line.removeprefix(b"\xef\xbb\xbf")
            self._first_line = False
        if not line:
            self.complete = self._data_fields == 1 and self._terminal_data
            self._data_fields = 0
            self._terminal_data = False
        else:
            field, _, value = line.partition(b":")
            if field == b"data":
                if not self._overflow and stream_error(line) is not None:
                    self.failed = True
                self._data_fields = min(2, self._data_fields + 1)
                value = value.removeprefix(b" ")
                self._terminal_data = (
                    self._data_fields == 1 and not self._overflow and value == b"[DONE]"
                )
        self._line.clear()
        self._overflow = False
