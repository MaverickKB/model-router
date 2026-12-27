"""Offer installed desktop packages to signed-in accounts only."""

from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

PACKAGES = {
    "router-desktop-mac-arm64.zip": "macOS · Apple silicon",
    "router-desktop-windows-x64.zip": "Windows · x64",
}


def desktop_router(portal) -> APIRouter:
    router = APIRouter()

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
        return {"files": files}

    @router.get("/downloads/{name}")
    async def download(request: Request, name: str):
        await portal.require_account(request)
        path = Path(request.app.state.store.directory) / "downloads" / name
        if name not in PACKAGES or path.is_symlink() or not path.is_file():
            raise HTTPException(404, "Package unavailable")
        return FileResponse(
            path,
            media_type="application/zip",
            filename=name,
            headers={
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )

    return router
