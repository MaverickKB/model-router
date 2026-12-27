"""Identify this Hermes request only at explicitly configured router origins."""  # noqa: N999 - Hermes loads plugins by their hyphenated directory name.

import os
import re
from urllib.parse import urlsplit


def _origin(value, *, configured=False):
    if not isinstance(value, str) or re.search(r"[^!-~]|\\", value):
        return None
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return None
    if (
        url.scheme not in ("http", "https")
        or not url.hostname
        or url.username is not None
    ):
        return None
    if url.query or url.fragment or url.netloc.endswith(":"):
        return None
    if configured and url.path not in ("", "/"):
        return None
    if port is None:
        port = 443 if url.scheme == "https" else 80
    return url.scheme, url.hostname, port


def _header(value):
    printable = re.sub(r"[^ -~]+", " ", str(value or ""))
    return " ".join(printable.split())[:180].rstrip()


def _identity(ctx, platform, session_id):
    job_id = ""
    job_name = ""
    profile = ctx.profile_name
    execution = ctx.current_cron_execution()
    if execution is not None:
        profile = execution.profile or profile
        job_id = execution.job_id
        job_name = execution.job_name
    elif platform == "cron":
        # Legacy scheduler sessions carry the job ID and the fire timestamp.
        match = re.fullmatch(
            r"cron_([A-Za-z0-9_-]+)_[0-9]{8}_[0-9]{6}", session_id or ""
        )
        if match:
            job_id = match.group(1)
    return {
        "X-Router-Caller": "Hermes",
        "X-Router-Profile": _header(profile),
        "X-Router-Platform": _header(platform),
        "X-Router-Session": _header(session_id),
        "X-Router-Job-Id": _header(job_id),
        "X-Router-Job-Name": _header(job_name),
        "X-Router-Pid": str(os.getpid()),
    }


def register(ctx):
    configured = ctx.get_config("origins", [])
    if not isinstance(configured, list):
        return
    origins = set()
    for value in configured:
        origin = _origin(value, configured=True)
        if origin:
            origins.add(origin)
    if not origins:
        return

    def identify(request, base_url="", session_id="", platform="", **kwargs):
        if _origin(base_url) not in origins:
            return None
        identity = _identity(ctx, platform, session_id)
        names = {name.lower() for name in identity}
        names.add("x-router-conversation")
        headers = {}
        for name, value in (request.get("extra_headers") or {}).items():
            if name.lower() not in names:
                headers[name] = value
        for name, value in identity.items():
            if value:
                headers[name] = value
        return {
            "request": {**request, "extra_headers": headers},
            "source": "hermes-router-identity",
        }

    ctx.register_middleware("llm_request", identify)
