"""Portal authenticator codes. Only the encrypted seed and a recovery digest persist."""

import base64
import secrets
import time
from urllib.parse import quote

from cryptography.hazmat.primitives.hashes import SHA1
from cryptography.hazmat.primitives.twofactor.totp import TOTP
from fastapi import HTTPException

STEP = 30
INVALID = "Use a new six-digit code from your authenticator or your recovery code."


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii")


def setup_uri(username: str, secret: str) -> str:
    label = quote("Model Router:" + username, safe=":")
    return f"otpauth://totp/{label}?secret={secret}&issuer=Model%20Router"


def matching_step(secret: str, code: str, last_step: int) -> int:
    if code.isascii() and code.isdecimal() and len(code) == 6:
        generator = TOTP(base64.b32decode(secret), 6, SHA1(), STEP)
        current = int(time.time()) // STEP
        for step in (current, current - 1, current + 1):
            if step > last_step and secrets.compare_digest(
                generator.generate(step * STEP), code.encode("ascii")
            ):
                return step
    raise HTTPException(401, INVALID)


class Authenticators:
    def __init__(self, store):
        self.store = store
        self.pending: dict[str, tuple[str, float]] = {}

    def begin(self, account: dict, session: str) -> dict:
        if self.store.authenticator_enabled(account["id"]):
            raise HTTPException(409, "An authenticator is already connected.")
        now = time.monotonic()
        for key, (_, expires) in list(self.pending.items()):
            if expires <= now:
                self.pending.pop(key)
        secret = new_secret()
        self.pending[session] = (secret, now + 600)
        return {"secret": secret, "uri": setup_uri(account["username"], secret)}

    def enable(self, owner: str, session: str, code: str) -> str:
        pending = self.pending.get(session)
        if pending is None or pending[1] <= time.monotonic():
            raise HTTPException(409, "Setup expired. Start again.")
        secret = pending[0]
        step = matching_step(secret, code, -1)
        recovery = secrets.token_hex(16)
        store = self.store
        with store.lock, store.db:
            if self.store.authenticator_enabled(owner):
                raise HTTPException(409, "An authenticator is already connected.")
            store._require_account(owner)
            store.db.execute(
                "INSERT INTO account_authenticators VALUES (?, ?, ?, ?)",
                (owner, store.cipher.encrypt(secret), store.cipher.lookup(recovery), step),
            )
            store.db.execute("DELETE FROM portal_sessions WHERE account_id=?", (owner,))
            store.db.execute("DELETE FROM account_activations WHERE account_id=?", (owner,))
        self.pending.pop(session, None)
        return recovery

    def verify(self, owner: str, code: str, *, disable=False) -> bool:
        """Consume a code atomically. Recovery signs out every browser and removes the lost factor."""
        store = self.store
        with store.lock, store.db:
            row = store.db.execute(
                "SELECT secret, recovery_digest, last_step FROM account_authenticators "
                "WHERE account_id=?", (owner,),
            ).fetchone()
            if row is None:
                if disable or code:
                    raise HTTPException(401, "Sign in again without a code.")
                return False
            if not code:
                raise HTTPException(428, "Enter your authenticator code.")
            secret, recovery_digest, last_step = row
            recovery = secrets.compare_digest(store.cipher.lookup(code), recovery_digest)
            if not recovery:
                step = matching_step(store.cipher.decrypt(secret), code, last_step)
                store.db.execute(
                    "UPDATE account_authenticators SET last_step=? WHERE account_id=?",
                    (step, owner),
                )
            if recovery or disable:
                store.db.execute("DELETE FROM account_authenticators WHERE account_id=?", (owner,))
                store.db.execute("DELETE FROM portal_sessions WHERE account_id=?", (owner,))
            return recovery
