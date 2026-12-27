"""Deliver a per-account setup grant separately from the installed app bytes."""

import asyncio
import ipaddress
import json
import os
import secrets
import shutil
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from ..identity import forwarded_request
from ..request_policy import internal_address
from ..routing import decide
from ..security.limits import RateLimit
from ..store import token_digest
from .downloads import ClientSetup
from .portal import COOKIE
from .principal import derive_principal, level_for

PACKAGES = {
    "desktop-windows.zip": "Windows · x64 and ARM64",
    "router-desktop-mac-arm64.zip": "macOS · Apple silicon",
    "router-desktop-windows-x64.zip": "Windows · x64",
}
PRIVATE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


def setup_address(request):
    base = os.environ.get("MODEL_ROUTER_PUBLIC_URL", "").rstrip("/")
    url = urlsplit(base)
    if (
        url.scheme == "https"
        and url.hostname
        and not (url.username or url.password or url.query or url.fragment)
    ):
        return base + "/v1"
    # Never resolve a supplied Host header to decide where a setup grant goes.
    peer = request.client.host if request.client else None
    local = request.scope.get("server")
    if (
        local
        and internal_address(peer)
        and internal_address(local[0])
        and not forwarded_request(request)
    ):
        address = ipaddress.ip_address(local[0])
        host = f"[{address}]" if address.version == 6 else str(address)
        return f"http://{host}:{local[1]}/v1"
    raise HTTPException(
        409, "Configure a public HTTPS address or use a direct private connection."
    )


def check_chat(request, account, route):
    app = request.app.state
    config = app.store.config()
    level = level_for(config, account["level_id"])
    if level and any(r.name == route for r in config.routes):
        principal = derive_principal(account, level, app.store)
        principal.allow_direct_models = False
        decision = decide(
            config,
            app.discovery.views(),
            principal,
            {"model": route, "stream": True},
            consider_capacity=False,
        )
        if decision["candidates"]:
            return
    raise HTTPException(409, "Choose an available chat route that supports streaming.")


def prepare_archive(path, setup):
    # Use an anonymous, private file. Each account receives its own copy and
    # the installed bundle and its code signature remain untouched.
    archive = tempfile.TemporaryFile()  # noqa: SIM115 - the response stream owns this file
    try:
        with path.open("rb") as source:
            shutil.copyfileobj(source, archive, length=1024 * 1024)
        with zipfile.ZipFile(archive, "a") as output:
            target = "router-setup.json"
            if path.name == "router-desktop-windows-x64.zip":
                target = "Router Desktop-win32-x64/" + target
            if target in output.namelist():
                raise ValueError("Installed package already contains setup data")
            output.writestr(target, json.dumps(setup))
        size = archive.tell()
        archive.seek(0)
        return archive, size
    except BaseException:
        archive.close()
        raise


def desktop_router(portal) -> APIRouter:
    router = APIRouter()
    downloads = RateLimit(capacity=4, period=60)

    @router.get("/downloads")
    async def desktop_downloads(request: Request):
        await portal.require_account(request)
        directory = Path(request.app.state.store.directory) / "downloads"
        files = []
        for name, label in PACKAGES.items():
            path = directory / name
            if path.is_file() and not path.is_symlink():
                files.append(
                    {
                        "label": label,
                        "url": "/api/v1/portal/downloads/" + name,
                        "size": path.stat().st_size,
                    }
                )
        result = {"files": files}
        if files:
            try:
                result["desktop_base_url"] = setup_address(request)
            except HTTPException as error:
                if error.status_code != 409:
                    raise
                # A listing remains useful when enrollment needs HTTPS.
        return result

    @router.get("/downloads/{name}")
    async def require_post(request: Request, name: str):
        await portal.require_account(request)
        raise HTTPException(405, "Use the download button in your account portal")

    @router.post("/downloads/{name}")
    async def download(request: Request, name: str, body: ClientSetup):
        account = await portal.require_account(request, True)
        if body.account_id != account["id"]:
            raise HTTPException(409, "Refresh after switching accounts.")
        store = request.app.state.store
        path = Path(store.directory) / "downloads" / name
        if name not in PACKAGES or path.is_symlink() or not path.is_file():
            raise HTTPException(404, "Package unavailable")
        downloads.take(account["id"])
        check_chat(request, account, body.route)
        address = setup_address(request)
        session = token_digest(request.cookies[COOKIE])
        try:
            token, expires = store.issue_desktop_setup(
                account["id"], session, PACKAGES[name], body.route
            )
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        setup = {
            "version": 1,
            "base_url": address,
            "route": body.route,
            "setup_key": token,
            "expires_at": int(expires),
        }
        archive, size = await asyncio.to_thread(prepare_archive, path, setup)

        async def chunks():
            try:
                while chunk := await asyncio.to_thread(archive.read, 512 * 1024):
                    yield chunk
            finally:
                archive.close()

        return StreamingResponse(
            chunks(),
            media_type="application/zip",
            headers={
                **PRIVATE,
                "Content-Disposition": f'attachment; filename="{name}"',
                "Content-Length": str(size),
            },
        )

    return router


def enrollment_router(store, identity):
    router = APIRouter()
    attempts = RateLimit(capacity=20, period=60)

    @router.post("/account/enroll")
    async def enroll(request: Request):
        source = request.client.host if request.client else "unknown"
        attempts.take(source)
        if request.headers.get("origin"):
            raise HTTPException(403, "Open the downloaded client to connect")
        try:
            body = await request.json()
        except (ValueError, UnicodeError):
            raise HTTPException(400, "Invalid setup data") from None
        token = body.get("setup_key") if isinstance(body, dict) else None
        expired = HTTPException(
            410,
            "Setup expired or already used. Download a fresh copy.",
            headers=PRIVATE,
        )
        if (
            not isinstance(token, str)
            or not token.startswith("setup_")
            or len(token) > 128
        ):
            raise expired
        setup = store.desktop_setup(token)
        if not setup:
            raise expired
        owner, platform, route = setup
        account = store.account_snapshot(owner)
        if not account:
            raise expired
        check_chat(request, account, route)
        try:
            async with identity.verification_slots:
                key, _ = await asyncio.to_thread(
                    store.create_account_key,
                    owner,
                    "Desktop " + platform.split(" · ")[0] + " " + secrets.token_hex(3),
                    setup_token=token,
                )
        except LookupError:
            raise expired from None
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return JSONResponse(
            {"key": key, "account_id": owner, "route": route}, headers=PRIVATE
        )

    return router
