"""Invitation delivery uses one token for all channels. All transports here are local fakes."""

import secrets
import smtplib
import ssl

import pytest
from test_accounts_admin import build

from gateway.accounts import mail

SETTINGS = {
    "enabled": True,
    "host": "smtp.example.org",
    "sender": "accounts@example.org",
    "link_origin": "https://router.example.org",
}
SMTP = "/api/v1/smtp"
ACCOUNTS = "/api/v1/accounts"


async def test_mail_settings_are_private_and_bound_to_the_saved_server(tmp_path):
    harness = await build(tmp_path)
    password = secrets.token_urlsafe(24)
    body = dict(SETTINGS, username="mailuser", password=password)
    async with harness.operator() as admin, harness.caller("unknown") as visitor:
        assert (await visitor.get(SMTP)).status_code == 401
        assert (await visitor.put(SMTP, json=body)).status_code == 401
        assert (
            await visitor.post(SMTP + "/test", json={"recipient": "a@example.org"})
        ).status_code == 401
        assert not (await admin.get(SMTP)).json()["enabled"]
        assert (await admin.put(SMTP, json=body)).json()["password_saved"]
        assert password not in harness.dump()
        assert password not in (await admin.get(SMTP)).text
        assert password not in (await admin.get("/api/v1/state")).text
        body.pop("password")
        assert (await admin.put(SMTP, json=body)).status_code == 200
        assert mail.read_settings(harness.store)["password"] == password
        for changes in (
            {"host": "new.example.org"},
            {"port": 465},
            {"username": "other"},
            {"security": "tls"},
        ):
            assert (await admin.put(SMTP, json=body | changes)).status_code == 422
        assert not (await admin.put(SMTP, json=SETTINGS)).json()["password_saved"]
    async with harness.operator(origin=False) as browser:
        assert (await browser.put(SMTP, json=SETTINGS)).status_code == 403


async def test_email_delivery_manual_fallback_and_address_changes(
    tmp_path, monkeypatch
):
    sent = []

    def accept(settings, recipient, subject, text):
        sent.append((recipient, subject, text))
        return ""

    monkeypatch.setattr(mail, "send", accept)
    harness = await build(tmp_path)
    email = "person+demo@example.org"
    body = {"username": "anna", "level_id": harness.level.id, "email": email}
    async with harness.operator() as admin:
        created = (await admin.post(ACCOUNTS, json=body)).json()
        path = ACCOUNTS + "/" + created["account"]["id"]
        issue = path + "/activation"
        assert not sent and "email" not in created["activation"]
        assert (await admin.put(SMTP, json=SETTINGS)).status_code == 200
        manual = await admin.post(issue, json={"send_email": False})
        assert not sent and "email" not in manual.json()
        invite = (await admin.post(issue)).json()
        assert invite["email"] == {"recipient": email, "error": ""}
        assert len(sent) == 1 and sent[0][0] == email
        assert "Activate" in sent[0][1] and invite["url"] in sent[0][2]
        assert invite["url"].startswith(
            "https://router.example.org/portal/activate#token="
        )
        assert (
            await admin.put(path, json={"email": "new@example.org"})
        ).status_code == 200
        stale = await admin.post(issue, json={"expected_email": email})
        assert stale.status_code == 409 and len(sent) == 1
        assert not harness.activate(invite["token"])
        invite = (await admin.post(issue)).json()
        assert sent[-1][0] == "new@example.org"
        assert harness.activate(invite["token"])
        reset = (await admin.post(issue)).json()
        assert "Reset" in sent[-1][1] and reset["url"] in sent[-1][2]
        assert reset["token"] not in harness.dump()
        assert email not in harness.dump() and "new@example.org" not in harness.dump()
        monkeypatch.setattr(mail, "send", lambda *args: "Unavailable")
        failed = (await admin.post(issue)).json()
        assert failed["email"]["error"] == "Unavailable"
        assert harness.activate(failed["token"])
        assert (await admin.delete(path)).status_code == 200
        assert harness.store.account_email(created["account"]["id"]) == ""


async def test_disabled_accounts_and_invalid_destinations_never_send(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(mail, "send", lambda *args: pytest.fail("unexpected mail"))
    harness = await build(tmp_path, enabled=False)
    async with harness.operator() as admin:
        for changes in (
            {"link_origin": "http://router.example.org"},
            {"link_origin": "https://router.example.org@elsewhere.example"},
            {"link_origin": "https://router.example.org/path"},
            {"sender": "a@example.org\r\nBcc: invalid@example.org"},
            {"host": "mail.example.org:465"},
            {"security": "none"},
        ):
            assert (await admin.put(SMTP, json=SETTINGS | changes)).status_code == 422
        await admin.put(SMTP, json=SETTINGS)
        body = {"username": "newuser", "level_id": harness.level.id}
        for bad in ("invalid", "a@example.org,b@example.org", "a@example.org\n"):
            assert (
                await admin.post(ACCOUNTS, json=dict(body, email=bad))
            ).status_code == 422
        assert (
            await admin.post(ACCOUNTS, json=dict(body, email="a@example.org"))
        ).status_code == 201


@pytest.mark.parametrize("mode", ["starttls", "tls"])
def test_mail_authentication_follows_verified_encryption(monkeypatch, mode):
    calls = []

    class Transport:
        def __init__(self, host, port, timeout, context=None):
            assert timeout > 0
            if context:
                self.verify(context)

        def verify(self, context):
            assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
            calls.append("encrypted")

        def starttls(self, context):
            self.verify(context)

        def login(self, username, password):
            calls.append("login")

        def send_message(self, message):
            assert message["To"] == "person@example.org"
            calls.append("send")

        def close(self):
            calls.append("close")

    monkeypatch.setattr(smtplib, "SMTP_SSL" if mode == "tls" else "SMTP", Transport)
    config = dict(
        SETTINGS, port=587, username="mail", password="example", security=mode
    )
    assert mail.send(config, "person@example.org", "test", "message") == ""
    assert calls == ["encrypted", "login", "send", "close"]
    if mode == "starttls":
        calls.clear()

        def refuse(*args, **kwargs):
            raise smtplib.SMTPNotSupportedError("sensitive server reply")

        monkeypatch.setattr(Transport, "starttls", refuse)
        result = mail.send(config, "person@example.org", "test", "message")
        assert result and "sensitive" not in result
        assert calls == ["close"]
