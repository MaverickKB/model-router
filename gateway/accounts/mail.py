"""Optional operator-managed SMTP. Link creation remains independent of delivery."""

import asyncio
import ipaddress
import json
import re
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from typing import Literal
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from pydantic import Field, SecretStr

from ..schema import Record
from ..security.limits import RateLimit


def valid_host(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        pass
    if not host or len(host) > 253:
        return False
    for part in host.split("."):
        if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part):
            return False
    return True


def mailbox(value: str) -> str:
    """Accept one plain address per envelope, without display names or lists."""
    local, _, domain = value.partition("@")
    if (
        len(value) > 254
        or len(local) > 64
        or not re.fullmatch(
            r"[A-Za-z0-9!#$%&'*+/=?^_{}|`~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_{}|`~-]+)*",
            local,
        )
        or not valid_host(domain)
        or ":" in domain
    ):
        raise HTTPException(422, "Enter one email address, such as user@example.org.")
    return value


class MailSettings(Record):
    enabled: bool = False
    host: str = ""
    port: int = Field(default=587, ge=1, le=65535)
    security: Literal["starttls", "tls"] = "starttls"
    sender: str = ""
    username: str = ""
    password: SecretStr | None = None
    link_origin: str = ""


class TestMessage(Record):
    recipient: str


def validate_origin(value: str) -> str:
    value = value.rstrip("/")
    try:
        url = urlsplit(value)
        if (
            url.scheme in ("https", "http")
            and valid_host(url.hostname or "")
            and url.port != 0
            and not url.path
            and url.username is None
            and re.fullmatch(r"https?://[A-Za-z0-9.\[\]:-]+", value)
        ):
            return value
    except ValueError:
        pass
    raise HTTPException(
        422, "Use the router address including https:// and omit /portal."
    )


def read_settings(store) -> dict:
    with store.lock:
        row = store.db.execute("SELECT body FROM account_mail WHERE id=1").fetchone()
    if row:
        return json.loads(store.cipher.decrypt(row[0]))
    return MailSettings().model_dump(exclude={"password"}) | {"password": ""}


def public_settings(settings: dict) -> dict:
    public = settings.copy()
    public["password_saved"] = bool(public.pop("password"))
    return public


def save_settings(store, body: MailSettings) -> dict:
    settings = body.model_dump(exclude={"password"})
    if body.link_origin:
        settings["link_origin"] = validate_origin(body.link_origin)
    if body.host and not valid_host(body.host):
        raise HTTPException(422, "Enter a mail server hostname without a URL or port.")
    if body.sender:
        mailbox(body.sender)
    if body.enabled:
        if not body.host or not body.sender:
            raise HTTPException(422, "Enter a mail server and sender address.")
        if not body.link_origin.startswith("https://"):
            raise HTTPException(
                422, "Automatic email needs the HTTPS address users open."
            )
    if body.username and (
        not body.username.isascii() or not body.username.isprintable()
    ):
        raise HTTPException(422, "Use a printable SMTP username.")
    with store.lock, store.db:
        previous = read_settings(store)
        password = body.password.get_secret_value() if body.password else ""
        if body.username and not password:
            # Never forward an existing credential to a different server.
            for field in ("host", "port", "security", "username"):
                if previous[field] != settings[field]:
                    raise HTTPException(
                        422, "Enter the password for this mail server and username."
                    )
            password = previous["password"]
        if bool(password) != bool(body.username) or not password.isascii():
            raise HTTPException(
                422, "Enter an SMTP username and app password, or leave both empty."
            )
        settings["password"] = password
        encrypted = store.cipher.encrypt(json.dumps(settings))
        store.db.execute(
            "INSERT OR REPLACE INTO account_mail VALUES (1, ?)", (encrypted,)
        )
    return public_settings(settings)


def send(settings: dict, recipient: str, subject: str, text: str) -> str:
    """An empty error means the SMTP server accepted the message."""
    message = EmailMessage()
    message["From"] = settings["sender"]
    message["To"] = recipient
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=False)
    message["Message-ID"] = make_msgid(domain=settings["sender"].split("@")[1])
    message.set_content(text)
    try:
        context = ssl.create_default_context()
        host, port = settings["host"], settings["port"]
        if settings["security"] == "tls":
            client = smtplib.SMTP_SSL(host, port, timeout=8, context=context)
        else:
            client = smtplib.SMTP(host, port, timeout=8)
        try:
            if settings["security"] == "starttls":
                client.starttls(context=context)
            if settings["username"]:
                client.login(settings["username"], settings["password"])
            client.send_message(message)
            return ""
        finally:
            client.close()
    except smtplib.SMTPAuthenticationError:
        return (
            "The server rejected the SMTP login. Check the username and app password."
        )
    except (ssl.SSLError, smtplib.SMTPNotSupportedError):
        return (
            "Check the server certificate, encryption mode and authentication support."
        )
    except (
        smtplib.SMTPRecipientsRefused,
        smtplib.SMTPSenderRefused,
        smtplib.SMTPDataError,
    ):
        return "The server rejected the message. Check the sender and recipient."
    except (OSError, ValueError, UnicodeError):
        return "Could not confirm email delivery. Check the mail server and port."


class AccountMail:
    def __init__(self, store):
        self.store = store
        self.slots = asyncio.Semaphore(3)
        self.test_limit = RateLimit(capacity=5, period=60)

    async def deliver(self, settings, recipient, subject, text):
        if self.slots.locked():
            return "The mail server is busy. Try again later."
        async with self.slots:
            return await asyncio.to_thread(send, settings, recipient, subject, text)

    async def link(self, link, account, purpose, allow_email):
        settings = read_settings(self.store)
        if settings["link_origin"]:
            link["url"] = (
                settings["link_origin"] + "/portal/activate#token=" + link["token"]
            )
        recipient = account.get("email")
        if not (
            allow_email
            and recipient
            and settings["enabled"]
            and self.store.config().accounts.enabled
        ):
            return link
        action = (
            "Activate your account" if purpose == "activate" else "Reset your password"
        )
        text = (
            f"Model Router\nUsername: {account['username']}\n\n"
            f"{action} using this private link within 72 hours. It works once.\n\n"
            f"{link['url']}\n\nIf you did not expect this message, contact your administrator."
        )
        error = await self.deliver(
            settings, recipient, f"Model Router | {action}", text
        )
        link["email"] = {"recipient": recipient, "error": error}
        return link


def add_mail_routes(router, identity, mail):
    @router.get("/smtp")
    async def smtp_settings(request: Request):
        await identity.require_operator(request)
        return public_settings(read_settings(mail.store))

    @router.put("/smtp")
    async def configure_smtp(request: Request, body: MailSettings):
        await identity.require_operator(request, True)
        return await asyncio.to_thread(save_settings, mail.store, body)

    @router.post("/smtp/test")
    async def test_smtp(request: Request, body: TestMessage):
        await identity.require_operator(request, True)
        mail.test_limit.take("smtp")
        settings = read_settings(mail.store)
        if not settings["host"] or not settings["sender"]:
            raise HTTPException(409, "Save the mail server and sender address first.")
        error = await mail.deliver(
            settings,
            mailbox(body.recipient),
            "Model Router | Test email",
            "Your Model Router administrator sent this message to check SMTP delivery.",
        )
        if error:
            raise HTTPException(502, error)
        return {"accepted": True}
