"""Operator and portal endpoints for accounts; owns their request shapes and response summaries."""

from __future__ import annotations

import asyncio
import os
import re
import time
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import Field, field_validator

from ..media import MEDIA_PATHS
from ..routing import decide, matches, private_routes
from ..schema import AccountLevel, Configuration, Record
from ..security.credentials import verify
from ..store import Store
from ..usage_report import account_report, portal_usage
from .devices import PEER_RULE, canonical_address, peer_bound, shadowing
from .downloads import add_portal_clients
from .limits import AccountLimits
from .mail import AccountMail, add_mail_routes, mailbox
from .payments import admin_payments, portal_payments
from .payments import view as billing_view
from .principal import derive_principal, level_for

USERNAME = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
USERNAME_RULE = (
    "Usernames are 2–64 lowercase letters, digits, dots, dashes or underscores"
)


class LinkOptions(Record):
    send_email: bool = True
    expected_email: str | None = None


class CreateAccount(Record):
    send_email: bool = True
    email: str = ""
    username: str
    name: str | None = None
    level_id: str

    @field_validator("username")
    @classmethod
    def lowercase(cls, value: str) -> str:
        return value.strip().lower()


class UpdateAccount(Record):
    email: str | None = None
    name: str | None = None
    level_id: str | None = None
    status: Literal["active", "suspended"] | None = None


class Verification(Record):
    code: str = Field(default="", max_length=64)


class RecoverAccess(Record):
    operator_key: str = Field(min_length=1, max_length=4096)


class FactorChange(Verification):
    current: str


class Login(Verification):
    username: str = Field(max_length=64)
    password: str
    remember: bool = True


class Activate(Verification):
    token: str
    password: str


class ChangePassword(Record):
    current: str
    new: str


class CreateKey(Record):
    name: str = Field(min_length=1, max_length=60)

    @field_validator("name", mode="before")
    @classmethod
    def strip(cls, value):
        return value.strip() if isinstance(value, str) else value


class RegisterDevice(Record):
    address: str = Field(max_length=64)
    name: str = Field(min_length=1, max_length=60)

    @field_validator("name", mode="before")
    @classmethod
    def strip(cls, value):
        return value.strip() if isinstance(value, str) else value


class DeviceEnabled(Record):
    enabled: bool


def require_username(username: str) -> str:
    if not USERNAME.match(username):
        raise HTTPException(422, USERNAME_RULE)
    return username


def store_error(exc: ValueError) -> HTTPException:
    message = str(exc)
    if message == "Username is already taken":
        return HTTPException(409, message)
    if message == "Account does not exist":
        return HTTPException(404, message)
    return HTTPException(422, message)


def public_url(request: Request) -> str:
    return (os.environ.get("MODEL_ROUTER_PUBLIC_URL") or str(request.base_url)).rstrip(
        "/"
    )


def activation_link(request: Request, token: str, expires: float) -> dict:
    # The token rides in the fragment so it never reaches server logs or Referer.
    return {
        "token": token,
        "url": f"{public_url(request)}/portal/activate#token={token}",
        "expires": expires,
    }


def account_summary(
    account: dict,
    store: Store,
    config: Configuration,
    limits: AccountLimits,
    now: float,
) -> dict:
    level = level_for(config, account["level_id"])
    activation = store.activation_for(account["id"])
    return {
        **account,
        # A link counts as pending only while it can still activate the account.
        "activation_pending": (
            activation is not None
            and activation["expires"] > now
            and account["status"] == "pending"
        ),
        "activation_expires": activation["expires"] if activation else None,
        "email": store.account_email(account["id"]),
        "authenticator_enabled": store.authenticator_enabled(account["id"]),
        "key_count": len(store.account_keys(account["id"])),
        "device_count": len(store.devices_for(account["id"])),
        "usage": limits.snapshot(account["id"], level, now) if level else None,
    }


def level_view(
    config: Configuration, views: list, account: dict, level: AccountLevel, store: Store
) -> dict:
    """Advertise account operations through the same permissions as live requests."""
    principal = derive_principal(account, level, store)
    chat_views = [engine for engine in views if engine["protocol"] != "xai_tts"]
    media_views = [engine for engine in views if engine["protocol"] == "openai"]
    routes = []
    for route in config.routes:
        if not route.enabled or not matches(route.name, level.route_names):
            continue
        operations = []
        for operation in ("text", "vision", "video", "tools", "decision", *MEDIA_PATHS):
            engines = media_views if operation in MEDIA_PATHS else chat_views
            required = {operation}
            if operation in {"vision", "video", "tools"}:
                required.add("text")
            decision = decide(
                config,
                engines,
                principal,
                {"model": route.name},
                required_capabilities=required,
                consider_capacity=False,
                caller_key_present=True,
            )
            if decision["candidates"]:
                operations.append(operation)
        routes.append(
            {
                "name": route.name,
                "purpose": route.purpose,
                "ready": bool(operations),
                "operations": operations,
            }
        )
    return {
        "id": level.id,
        "name": level.name,
        "description": level.description,
        "access_type": level.access_type,
        "price_percent": level.price_percent,
        "routes": routes,
        "model_patterns": []
        if any(private_routes(config, principal))
        else level.model_patterns,
        "allow_cloud": level.allow_cloud,
        "allow_direct_models": level.allow_direct_models,
        "token_budget": level.token_budget.model_dump() if level.token_budget else None,
        "max_concurrency": level.max_concurrency,
    }


def observed_devices(
    account: dict, callers: list[dict], keys: list[dict]
) -> list[dict]:
    """This account's own observed callers; other accounts' connections never appear."""
    names = {key["id"]: key["name"] for key in keys}
    prefix = f"{account['name']} · "
    return [
        {
            "source_address": caller["source_address"],
            "software": caller["software"],
            "reported_name": caller["reported_name"],
            "last_seen": caller["last_seen"],
            "last_path": caller["last_path"],
            "via": {"registered_device": "device", "portal_session": "portal"}.get(
                caller["identity_basis"], "key"
            ),
            # A revoked key keeps the name it was observed under.
            "credential_name": names.get(caller.get("key_id"))
            or caller["name"].removeprefix(prefix),
        }
        for caller in callers
        if caller.get("account_id") == account["id"]
    ]


async def private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def admin_router(store: Store, identity, discovery, proxy, portal=None) -> APIRouter:
    router = APIRouter(dependencies=[Depends(private_response)])

    mail = AccountMail(store)
    add_mail_routes(router, identity, mail)
    admin_payments(router, identity, proxy.billing)

    def summaries(accounts: list[dict]) -> list[dict]:
        config, now = store.config(), time.time()
        return [
            account_summary(account, store, config, proxy.limits, now)
            for account in accounts
        ]

    def existing(account_id: str) -> dict:
        account = store.account_snapshot(account_id)
        if account is None:
            raise HTTPException(404, "Account does not exist")
        return account

    @router.get("/accounts")
    async def list_accounts(request: Request):
        await identity.require_operator(request)
        return {"accounts": await asyncio.to_thread(summaries, store.accounts())}

    @router.get("/accounts/{account_id}")
    async def account_detail(account_id: str, request: Request):
        await identity.require_operator(request)
        account = existing(account_id)

        def load():
            config = store.config()
            now = time.time()
            return {
                "account": summaries([account])[0],
                "keys": store.account_keys(account_id),
                "devices": store.devices_for(account_id),
                "usage_windows": store.usage_windows(account_id),
                "usage": account_report(store, config, account, now, proxy.limits),
            }

        return await asyncio.to_thread(load)

    @router.post("/accounts", status_code=201)
    async def create_account(body: CreateAccount, request: Request):
        await identity.require_operator(request, True)
        username = require_username(body.username)

        def provision():
            account = store.create_account(
                username, body.name or username, body.level_id,
                email=mailbox(body.email) if body.email else "",
            )
            token, expires = store.issue_activation(account["id"], "activate")
            return summaries([account])[0], token, expires

        try:
            account, token, expires = await asyncio.to_thread(provision)
        except ValueError as exc:
            raise store_error(exc)
        return {
            "account": account,
            "activation": await mail.link(
                activation_link(request, token, expires), account, "activate", body.send_email
            ),
        }

    @router.put("/accounts/{account_id}")
    async def update_account(account_id: str, body: UpdateAccount, request: Request):
        await identity.require_operator(request, True)
        account = existing(account_id)
        status = body.status
        if (
            status == "active"
            and account["status"] != "active"
            and await asyncio.to_thread(store.account_verifier, account_id) is None
        ):
            if account["status"] == "pending":
                raise HTTPException(
                    422, "Activate the account with its link before enabling it"
                )
            # Suspended before it was ever activated: re-enabling returns the
            # account to pending. The link issued before suspension is voided
            # first so it is never live again; the operator issues a fresh one.
            status = "pending"
            await asyncio.to_thread(store.clear_activation, account_id)
        try:
            updated = await asyncio.to_thread(
                store.update_account,
                account_id,
                name=body.name,
                email=mailbox(body.email) if body.email else body.email,
                level_id=body.level_id,
                status=status,
            )
        except ValueError as exc:
            raise store_error(exc)
        if status == "suspended" and portal is not None:
            portal.drop_account(account_id)
        return {"account": (await asyncio.to_thread(summaries, [updated]))[0]}

    @router.post("/accounts/{account_id}/activation")
    async def issue_activation(
        account_id: str, request: Request, body: LinkOptions | None = None
    ):
        await identity.require_operator(request, True)

        def issue():
            # The address shown to the operator must still belong to this
            # account when the one-time link is created.
            with store.lock:
                account = existing(account_id)
                if account["status"] == "suspended":
                    raise HTTPException(409, "Enable the account before issuing a link")
                account["email"] = store.account_email(account_id)
                if (
                    body and body.expected_email is not None
                    and body.expected_email != account["email"]
                ):
                    raise HTTPException(409, "Email address changed. Reopen the account to check it.")
                purpose = "activate" if account["status"] == "pending" else "reset"
                token, expires = store.issue_activation(account_id, purpose)
                return account, purpose, token, expires

        account, purpose, token, expires = await asyncio.to_thread(issue)
        # The store dropped the rows; the resolver's map must forget them too.
        if portal is not None:
            portal.drop_account(account_id)
        return await mail.link(
            activation_link(request, token, expires), account, purpose,
            body is None or body.send_email,
        )

    @router.post("/accounts/{account_id}/recover")
    async def recover_access(account_id: str, body: RecoverAccess, request: Request):
        await identity.require_operator(request, True)
        identity.login_limit.take(request.client.host if request.client else "unknown")
        verifier = identity.admin_verifier
        if not verifier:
            raise HTTPException(409, "Create an operator key in Settings > Access first.")
        async with identity.verification_slots:
            valid = await asyncio.to_thread(verify, verifier, body.operator_key)
        if not valid or verifier != identity.admin_verifier:
            raise HTTPException(401, "Operator key is incorrect")
        async with portal.changes:
            account = existing(account_id)
            if account["status"] != "active" or not store.authenticator_enabled(account_id):
                raise HTTPException(409, "Recovery requires an active account with an authenticator.")
            token, expires = store.issue_activation(account_id, "reset", recover_factor=True)
            portal.drop_account(account_id)
        return JSONResponse(
            await mail.link(activation_link(request, token, expires), account, "recover", False),
            headers={"Cache-Control": "no-store"},
        )

    @router.delete("/accounts/{account_id}")
    async def delete_account(account_id: str, request: Request):
        await identity.require_operator(request, True)
        existing(account_id)
        try:
            await asyncio.to_thread(store.delete_account, account_id)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
        return {"ok": True}

    @router.delete("/accounts/{account_id}/keys/{key_id}")
    async def revoke_account_key(account_id: str, key_id: str, request: Request):
        await identity.require_operator(request, True)
        existing(account_id)
        if not await asyncio.to_thread(store.revoke_account_key, account_id, key_id):
            raise HTTPException(404, "Key does not exist")
        return {"ok": True}

    # Device rows stay manageable while either switch is off (F1): they are
    # inert then, not gone.
    @router.get("/devices")
    async def list_devices(request: Request):
        await identity.require_operator(request)
        config = store.config()
        names = {account["id"]: account["name"] for account in store.accounts()}
        return {
            "devices": [
                {
                    **device,
                    "account_name": names.get(device["account_id"], ""),
                    "shadows": shadowing(config, device["address"]),
                }
                for device in store.devices()
            ]
        }

    @router.put("/devices/{device_id}")
    async def set_device_enabled(device_id: str, body: DeviceEnabled, request: Request):
        await identity.require_operator(request, True)
        device = await asyncio.to_thread(
            store.set_device_enabled, device_id, body.enabled
        )
        if device is None:
            raise HTTPException(404, "Device does not exist")
        return {"device": device}

    @router.delete("/devices/{device_id}")
    async def remove_device(device_id: str, request: Request):
        await identity.require_operator(request, True)
        if not await asyncio.to_thread(store.remove_device, device_id):
            raise HTTPException(404, "Device does not exist")
        return {"ok": True}

    return router


def portal_router(store: Store, identity, portal, discovery, proxy, identify_caller) -> APIRouter:
    router = APIRouter(dependencies=[Depends(private_response)])

    portal_payments(router, portal, proxy.billing)
    add_portal_clients(router, store, portal, proxy, identify_caller, public_url)

    @router.get("/status")
    async def status(request: Request):
        settings = store.config().accounts
        signed_in = False
        if settings.enabled:
            try:
                await portal.require_account(request)
                signed_in = True
            except HTTPException:
                pass
        return {
            "enabled": settings.enabled,
            "device_registration_enabled": (
                settings.enabled and settings.device_registration_enabled
            ),
            "signed_in": signed_in,
        }

    @router.post("/activate")
    async def activate(body: Activate, request: Request):
        return await portal.activate(request, body)

    @router.post("/login")
    async def login(body: Login, request: Request):
        return await portal.login(request, body)

    @router.post("/authenticator/setup")
    async def setup(request: Request):
        result = await portal.start_authenticator(request)
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @router.post("/authenticator/enable")
    async def enable(body: FactorChange, request: Request):
        return await portal.change_authenticator(request, body, enable=True)

    @router.post("/authenticator/disable")
    async def disable(body: FactorChange, request: Request):
        return await portal.change_authenticator(request, body, enable=False)

    @router.post("/logout")
    async def logout(request: Request):
        return await portal.logout(request)

    @router.get("/me")
    async def me(request: Request):
        account = await portal.require_account(request)
        config, now = store.config(), time.time()
        level = level_for(config, account["level_id"])

        def load():
            keys = store.account_keys(account["id"])
            return keys, observed_devices(account, store.callers(), keys)

        keys, observed = await asyncio.to_thread(load)
        # Registration is a list only while the dev-mode switch is on; the
        # page hides the whole registration surface on null.
        registered = (
            [
                {**device, "shadowed": bool(shadowing(config, device["address"]))}
                for device in store.devices_for(account["id"])
            ]
            if config.accounts.device_registration_enabled
            else None
        )
        return {
            "account": {
                field: account[field]
                for field in (
                    "id",
                    "username",
                    "name",
                    "status",
                    "created",
                    "activated_at",
                    "last_login",
                )
            },
            "level": (
                level_view(config, discovery.views(), account, level, store) if level else None
            ),
            "usage": proxy.limits.snapshot(account["id"], level, now)
            if level
            else None,
            "billing": billing_view(proxy.billing, account["id"]),
            "keys": keys,
            "devices": {"observed": observed, "registered": registered},
            "source_address": request.client.host if request.client else "",
            "authenticator_enabled": store.authenticator_enabled(account["id"]),
            "base_url": public_url(request) + "/v1",
        }

    @router.put("/password")
    async def change_password(body: ChangePassword, request: Request):
        return await portal.change_password(request, body)

    @router.get("/usage")
    async def usage(request: Request):
        """This account's own token history, key split, budget and charge."""
        account = await portal.require_account(request)
        config, now = store.config(), time.time()
        return await asyncio.to_thread(
            portal_usage, store, config, account, now, proxy.limits
        )

    @router.post("/keys", status_code=201)
    async def create_key(body: CreateKey, request: Request):
        account = await portal.require_account(request, True)
        try:
            key, record = await asyncio.to_thread(
                store.create_account_key, account["id"], body.name
            )
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        return {"key": key, "record": record}

    @router.delete("/keys/{key_id}")
    async def revoke_key(key_id: str, request: Request):
        account = await portal.require_account(request, True)
        if not await asyncio.to_thread(store.revoke_account_key, account["id"], key_id):
            raise HTTPException(404, "Key does not exist")
        return {"ok": True}

    def require_registration() -> None:
        # Checked after the session so the answer differs only for signed-in users.
        if not store.config().accounts.device_registration_enabled:
            raise HTTPException(404, "Device registration is not enabled")

    @router.post("/devices", status_code=201)
    async def register_device(body: RegisterDevice, request: Request):
        account = await portal.require_account(request, True)
        require_registration()
        try:
            address = canonical_address(body.address)
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        peer = request.client.host if request.client else None
        if not peer_bound(address, peer):
            raise HTTPException(422, PEER_RULE)
        try:
            device = await asyncio.to_thread(
                store.register_device, account["id"], address, body.name
            )
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        config = store.config()
        return {"device": {**device, "shadowed": bool(shadowing(config, address))}}

    @router.delete("/devices/{device_id}")
    async def remove_device(device_id: str, request: Request):
        account = await portal.require_account(request, True)
        require_registration()
        # Scoped to the session's account: another account's device is "not found".
        if not await asyncio.to_thread(store.remove_device, device_id, account["id"]):
            raise HTTPException(404, "Device does not exist")
        return {"ok": True}

    return router
