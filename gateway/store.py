from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import shutil
import sqlite3
import threading
import time
from pathlib import Path
from uuid import uuid4

from .accounts.limits import REPORTING_WINDOW_SECONDS, window_start
from .caller_records import caller_id, merge_observations
from .caller_sources import UNNAMED_CALLER, ensure_source_identity, normalized_address
from .caller_sources import source_identity as caller_source_identity
from .engine_identity import merged_configuration
from .migration import configuration as migrate_configuration
from .network.caller_evidence import DiscoveryCallerEvidence
from .network.report import write_json
from .schema import Configuration
from .security.credentials import CredentialCipher, digest, verify
from .source_names import SourceNames

ACTIVATION_SECONDS = 72 * 3600
RECOVERY_PREFIX = "mrf_"
MAX_ACCOUNT_KEYS = 20
MAX_ACCOUNT_DEVICES = 10
KEY_TOUCH_SECONDS = 60
ACCOUNT_STATUSES = ("pending", "active", "suspended")
ACTIVE_EVENT_SQL = (
    "json_extract(body, '$.status') IN ('routing', 'waiting', 'running', 'recovering')"
)
ACTIVATION_PURPOSES = ("activate", "reset")
USAGE_RETENTION_SECONDS = 35 * 86400
ACCOUNT_FIELDS = (
    "id",
    "username",
    "name",
    "level_id",
    "status",
    "created",
    "activated_at",
    "last_login",
)
DEVICE_FIELDS = (
    "id",
    "account_id",
    "address",
    "name",
    "enabled",
    "created",
    "last_matched",
)
USAGE_FIELDS = (
    "account_id",
    "window_start",
    "window_seconds",
    "prompt_tokens",
    "completion_tokens",
    "estimated_tokens",
    "requests",
)


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Conflict(Exception):
    pass


class Store:
    """Atomic operator configuration and request metadata. Credentials never enter views."""

    def __init__(self, directory: str):
        root = Path(directory)
        self.directory = root
        self.discovery_directory = Path(
            os.environ.get("MODEL_ROUTER_DISCOVERY_STATE", str(root / "discovery"))
        )
        self.discovery_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        previous_report = root / "network.json"
        if (
            previous_report.exists()
            and not (self.discovery_directory / "network.json").exists()
        ):
            shutil.copy2(previous_report, self.discovery_directory / "network.json")
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(root, 0o700)
        path = root / "router.db"
        fresh_install = not path.exists()
        self.cipher = CredentialCipher(root)
        self.lock = threading.RLock()
        self.live_ids: set[str] = set()
        self._caller_source_evidence = DiscoveryCallerEvidence(
            self.discovery_directory
        )
        # Address -> name from the tailnet, mDNS and this router's engine table.
        # Reads answer from a cache; refresh() is called off the request path.
        self.source_names = SourceNames()
        self.db = sqlite3.connect(path, check_same_thread=False)
        os.chmod(path, 0o600)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA secure_delete=ON")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS client_keys (digest TEXT PRIMARY KEY, client_id TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS client_credentials (lookup TEXT PRIMARY KEY, verifier TEXT NOT NULL, client_id TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS operator_sessions (digest TEXT PRIMARY KEY, expires REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS operator_identity (id INTEGER PRIMARY KEY, verifier TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS installation (id INTEGER PRIMARY KEY CHECK (id=1), setup_complete INTEGER NOT NULL CHECK (setup_complete IN (0,1)));
            CREATE TABLE IF NOT EXISTS first_app_request (id INTEGER PRIMARY KEY CHECK(id=1));
            CREATE TABLE IF NOT EXISTS callers (id TEXT PRIMARY KEY, seen REAL NOT NULL, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS caller_source_names (source_key TEXT PRIMARY KEY, name TEXT NOT NULL, updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, ts REAL NOT NULL, body TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
            CREATE TABLE IF NOT EXISTS accounts (
              id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
              level_id TEXT NOT NULL,
              status TEXT NOT NULL CHECK (status IN ('pending','active','suspended')),
              created REAL NOT NULL, activated_at REAL, last_login REAL);
            CREATE TABLE IF NOT EXISTS payment_settings (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS billing_plans (account_id TEXT PRIMARY KEY, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS billing_ledger (
              reference TEXT PRIMARY KEY, account_id TEXT NOT NULL, ts REAL NOT NULL, body TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS billing_history ON billing_ledger(account_id, ts);
            CREATE TABLE IF NOT EXISTS billing_orders (
              id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL,
              remote_id TEXT UNIQUE, status TEXT NOT NULL, body TEXT NOT NULL);
            CREATE UNIQUE INDEX IF NOT EXISTS billing_open ON billing_orders(account_id)
              WHERE status IN ('pending','active');
            CREATE TABLE IF NOT EXISTS account_mail (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS account_emails (account_id TEXT PRIMARY KEY, address TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS account_credentials (
              account_id TEXT PRIMARY KEY, verifier TEXT NOT NULL, updated REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS account_activations (
              digest TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE, expires REAL NOT NULL,
              purpose TEXT NOT NULL CHECK (purpose IN ('activate','reset')));
            CREATE TABLE IF NOT EXISTS account_keys (
              id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL,
              lookup TEXT NOT NULL UNIQUE, verifier TEXT NOT NULL, created REAL NOT NULL, last_used REAL);
            CREATE INDEX IF NOT EXISTS account_keys_account ON account_keys(account_id);
            CREATE TABLE IF NOT EXISTS account_authenticators (
              account_id TEXT PRIMARY KEY, secret TEXT NOT NULL,
              recovery_digest TEXT NOT NULL, last_step INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS portal_sessions (
              digest TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires REAL NOT NULL, created REAL NOT NULL);
            CREATE INDEX IF NOT EXISTS portal_sessions_account ON portal_sessions(account_id);
            CREATE TABLE IF NOT EXISTS desktop_setups (
              digest TEXT PRIMARY KEY, session TEXT NOT NULL, account_id TEXT NOT NULL,
              platform TEXT NOT NULL, route TEXT NOT NULL, expires REAL NOT NULL,
              UNIQUE(account_id, platform));
            CREATE TABLE IF NOT EXISTS registered_devices (
              id TEXT PRIMARY KEY, account_id TEXT NOT NULL, address TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
              enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)), created REAL NOT NULL, last_matched REAL);
            CREATE INDEX IF NOT EXISTS registered_devices_account ON registered_devices(account_id);
            CREATE TABLE IF NOT EXISTS usage_windows (
              account_id TEXT NOT NULL, window_start REAL NOT NULL, window_seconds INTEGER NOT NULL,
              prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (account_id, window_start, window_seconds));
            -- Per-principal token totals. Accounts are only one kind of
            -- principal; an origin or a bare address has tokens too. This table
            -- counts them all so a report can exist before any limit does.
            CREATE TABLE IF NOT EXISTS principal_usage (
              principal TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
              login TEXT NOT NULL DEFAULT '', window_start REAL NOT NULL,
              window_seconds INTEGER NOT NULL,
              prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (principal, window_start, window_seconds));
            CREATE INDEX IF NOT EXISTS principal_usage_login ON principal_usage(login);
            CREATE INDEX IF NOT EXISTS principal_usage_window ON principal_usage(window_start);
            -- Per-caller-source token totals. The Callers tab groups observed
            -- endpoints by source_key, so this table uses the same key. A
            -- principal can span sources (an origin behind an address), and a
            -- source can span principals (a keyed and an unkeyed request from
            -- one address); this ledger answers "what did this caller spend".
            CREATE TABLE IF NOT EXISTS caller_usage (
              source_key TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
              login TEXT NOT NULL DEFAULT '', window_start REAL NOT NULL,
              window_seconds INTEGER NOT NULL,
              prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (source_key, window_start, window_seconds));
            CREATE INDEX IF NOT EXISTS caller_usage_window ON caller_usage(window_start);
            CREATE TABLE IF NOT EXISTS caller_totals (
              source_key TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '',
              login TEXT NOT NULL DEFAULT '',
              prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
              first_seen REAL NOT NULL, last_seen REAL NOT NULL);
            -- Token totals per principal, caller source and served model.
            -- Prices differ by model, and the console groups by caller, so a
            -- charge estimate needs both dimensions on one row.
            CREATE TABLE IF NOT EXISTS model_usage (
              principal TEXT NOT NULL, source_key TEXT NOT NULL, model TEXT NOT NULL,
              window_start REAL NOT NULL, window_seconds INTEGER NOT NULL,
              prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (principal, source_key, model, window_start, window_seconds));
            CREATE INDEX IF NOT EXISTS model_usage_window ON model_usage(window_start);
            CREATE TABLE IF NOT EXISTS private_model_usage (
              principal TEXT NOT NULL, model TEXT NOT NULL, alias TEXT NOT NULL,
              window_start REAL NOT NULL, prompt INTEGER NOT NULL, completion INTEGER NOT NULL,
              estimated INTEGER NOT NULL, requests INTEGER NOT NULL,
              PRIMARY KEY(principal,model,alias,window_start));
            CREATE INDEX IF NOT EXISTS private_model_window ON private_model_usage(window_start);
            CREATE INDEX IF NOT EXISTS model_usage_source ON model_usage(source_key);
            -- Token totals per account API key, so the portal can show which
            -- of a person's keys spent what.
            CREATE TABLE IF NOT EXISTS key_usage (
              account_id TEXT NOT NULL, key_id TEXT NOT NULL, window_start REAL NOT NULL,
              window_seconds INTEGER NOT NULL,
              prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_tokens INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
              PRIMARY KEY (account_id, key_id, window_start, window_seconds));
            CREATE INDEX IF NOT EXISTS key_usage_window ON key_usage(window_start);
        """)
        # Keep polling and restart cleanup independent of the retained history size.
        self.db.execute(
            f"CREATE INDEX IF NOT EXISTS events_active_ts ON events(ts) WHERE {ACTIVE_EVENT_SQL}"
        )
        self.db.execute(
            "CREATE INDEX IF NOT EXISTS events_orphaned_ts ON events(ts) "
            "WHERE json_extract(body, '$.status') = 'orphaned'"
        )
        self.db.execute(
            "INSERT OR IGNORE INTO installation VALUES (1, ?)",
            (0 if fresh_install else 1,),
        )
        self.db.execute(
            "INSERT OR IGNORE INTO config VALUES (1, ?)",
            (Configuration().model_dump_json(),),
        )
        self.db.commit()
        raw = json.loads(
            self.db.execute("SELECT body FROM config WHERE id=1").fetchone()[0]
        )
        self._config = Configuration.model_validate(migrate_configuration(raw))
        self.db.execute(
            "UPDATE config SET body=? WHERE id=1", (self._config.model_dump_json(),)
        )
        self.db.commit()
        self._setup_complete = bool(
            self.db.execute(
                "SELECT setup_complete FROM installation WHERE id=1"
            ).fetchone()[0]
        )
        # A configuration save closes bootstrap access. App onboarding has
        # separate evidence and must never extend that access window.
        self.app_verified = bool(self.db.execute("SELECT 1 FROM first_app_request").fetchone())
        if not self.app_verified:
            existing = self.db.execute("""
                SELECT 1 FROM events
                WHERE json_extract(body, '$.status') = 'completed'
                  AND json_extract(body, '$.caller.identity_basis') != 'operator_test'
                  AND json_extract(body, '$.http_status') BETWEEN 200 AND 299
                LIMIT 1
            """).fetchone()
            if existing:
                self.db.execute("INSERT OR IGNORE INTO first_app_request VALUES (1)")
                self.db.commit()
                self.app_verified = True
        self._migrate_callers()
        self.backfill_caller_usage()
        self.publish_discovery_policy()
        self._secrets = {}
        migrated = False
        for owner, value in self.db.execute("SELECT id, value FROM secrets").fetchall():
            plain = self.cipher.decrypt(value) if value.startswith("fernet:") else value
            if owner == "operator":
                self.db.execute(
                    "INSERT OR IGNORE INTO operator_identity VALUES (1, ?)",
                    (digest(plain),),
                )
                self.db.execute("DELETE FROM secrets WHERE id=?", (owner,))
                migrated = True
            else:
                self._secrets[owner] = plain
                if not value.startswith("fernet:"):
                    self.db.execute(
                        "UPDATE secrets SET value=? WHERE id=?",
                        (self.cipher.encrypt(plain), owner),
                    )
                    migrated = True
        self.db.commit()
        if migrated:
            self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            self.db.execute("VACUUM")
        self._key_owners = {
            row[0]
            for row in self.db.execute(
                "SELECT client_id FROM client_credentials UNION SELECT client_id FROM client_keys"
            )
        }
        self._key_touched: dict[str, float] = {}
        self._load_account_caches()

    def _load_account_caches(self):
        # Request paths read these dictionaries without I/O. Each reload
        # builds fresh dictionaries and swaps them in, never mutates in place.
        accounts = {
            row[0]: dict(zip(ACCOUNT_FIELDS, row))
            for row in self.db.execute(
                "SELECT id, username, name, level_id, status, created, activated_at, last_login FROM accounts"
            )
        }
        devices = {}
        for row in self.db.execute(
            "SELECT id, account_id, address, name, enabled, created, last_matched FROM registered_devices"
        ):
            device = dict(zip(DEVICE_FIELDS, row))
            device["enabled"] = bool(device["enabled"])
            devices[device["id"]] = device
        self._accounts = accounts
        self._accounts_by_username = {
            account["username"]: account["id"] for account in accounts.values()
        }
        self._devices = devices
        self._devices_by_address = {
            device["address"]: device for device in devices.values()
        }

    def publish_discovery_policy(self):
        policy = self._config.discovery.model_dump()
        hosts = []
        for route in self._config.routes:
            if not route.enabled:
                continue
            for selector in (route.primary, route.fallback):
                if selector:
                    for host in selector.hosts:
                        if host not in hosts:
                            hosts.append(host)
        policy["follow_hosts"] = hosts
        write_json(
            self.discovery_directory / "policy.json",
            policy,
        )

    def operator_verifier(self) -> str:
        with self.lock:
            row = self.db.execute(
                "SELECT verifier FROM operator_identity WHERE id=1"
            ).fetchone()
            return row[0] if row else ""

    def set_operator_verifier(self, verifier: str):
        with self.lock:
            self.db.execute(
                "INSERT OR REPLACE INTO operator_identity VALUES (1, ?)", (verifier,)
            )
            self.db.commit()

    def clear_operator_sessions(self):
        with self.lock:
            self.db.execute("DELETE FROM operator_sessions")
            self.db.commit()

    def operator_sessions(self) -> dict[str, float]:
        with self.lock:
            self.db.execute(
                "DELETE FROM operator_sessions WHERE expires <= ?", (time.time(),)
            )
            self.db.commit()
            return dict(
                self.db.execute(
                    "SELECT digest, expires FROM operator_sessions ORDER BY expires LIMIT 128"
                )
            )

    def save_operator_session(self, key: str, expires: float):
        with self.lock:
            # Expired rows are dropped here so the table follows live sessions
            # while the process runs, not only when a reader asks for them.
            self.db.execute(
                "DELETE FROM operator_sessions WHERE expires <= ?", (time.time(),)
            )
            self.db.execute(
                "INSERT OR REPLACE INTO operator_sessions VALUES (?, ?)", (key, expires)
            )
            self.db.commit()

    def revoke_operator_session(self, key: str):
        with self.lock:
            self.db.execute("DELETE FROM operator_sessions WHERE digest=?", (key,))
            self.db.commit()

    def interrupt_unfinished(self):
        """No pending request survives a process restart, including recovery waits."""
        with self.lock, self.db:
            self.db.execute(
                f"""
                UPDATE events
                SET body = json_set(body, '$.status', 'interrupted',
                    '$.elapsed_ms', CAST(ROUND((? - ts) * 1000) AS INTEGER))
                WHERE {ACTIVE_EVENT_SQL}
                """,
                (time.time(),),
            )

    def config(self) -> Configuration:
        # Policy reads on the request path do not perform SQLite I/O.
        return self._config.model_copy(deep=True)

    @property
    def setup_required(self) -> bool:
        """Whether this state has not completed its first owner setup action."""
        return not self._setup_complete

    def complete_setup(self):
        with self.lock:
            if self._setup_complete:
                return
            with self.db:
                self.db.execute(
                    "UPDATE installation SET setup_complete=1 WHERE id=1"
                )
            self._setup_complete = True

    def save(
        self, config: Configuration, *, engine_secrets: dict[str, str] | None = None
    ) -> Configuration:
        with self.lock:
            setup_required = not self._setup_complete
            current = Configuration.model_validate_json(
                self.db.execute("SELECT body FROM config WHERE id=1").fetchone()[0]
            )
            if config.revision != current.revision:
                raise Conflict("Settings changed elsewhere. Refresh before saving.")
            config.validate_endpoint_changes(current)
            for engine in config.engines:
                if engine.id in (engine_secrets or {}) and engine.resale_models:
                    if engine_secrets[engine.id] != self.secret(engine.id):
                        raise ValueError("Clear resale approval before replacing the API key")
            # Accounts reference levels by id from outside the revisioned blob,
            # so a level with accounts is refused rather than silently orphaned.
            kept_levels = {level.id for level in config.account_levels}
            counts = self.level_account_counts()
            vip_levels = {
                level.id
                for level in config.account_levels
                if level.access_type == "vip"
            }
            if vip_levels:
                for account in self._accounts.values():
                    if account["level_id"] in vip_levels and self.has_billing_plan(
                        account["id"]
                    ):
                        raise ValueError("Close billing on all accounts before making this level VIP.")
            for level in current.account_levels:
                if level.id not in kept_levels and counts.get(level.id):
                    raise ValueError(
                        f"Move {counts[level.id]} account(s) off level '{level.name}' before removing it"
                    )
            # Account ids double as principal ids (events.client_id,
            # callers.policy_id, route-map edges), so a client or level may
            # not take one without mis-attributing that account's traffic.
            principal_ids = {c.id for c in config.clients} | kept_levels
            if principal_ids & set(self._accounts):
                raise ValueError("Client and level ids must not reuse an account id")
            config = config.model_copy(
                update={
                    "revision": current.revision + 1,
                    "upgraded_from_schema": current.upgraded_from_schema,
                }
            )
            next_secrets = dict(self._secrets)
            next_key_owners = set(self._key_owners)
            # Commit every identity change together. Publish cache changes only
            # after commit so a failed write cannot leave a half-merged engine.
            with self.db:
                for removed in {e.id for e in current.engines} - {
                    e.id for e in config.engines
                }:
                    self.db.execute("DELETE FROM secrets WHERE id=?", (removed,))
                    next_secrets.pop(removed, None)
                for removed in {c.id for c in current.clients} - {
                    c.id for c in config.clients
                }:
                    self.db.execute(
                        "DELETE FROM client_keys WHERE client_id=?", (removed,)
                    )
                    self.db.execute(
                        "DELETE FROM client_credentials WHERE client_id=?", (removed,)
                    )
                    next_key_owners.discard(removed)
                self.db.execute(
                    "UPDATE config SET body=? WHERE id=1", (config.model_dump_json(),)
                )
                if setup_required:
                    self.db.execute(
                        "UPDATE installation SET setup_complete=1 WHERE id=1"
                    )
                for owner, value in (engine_secrets or {}).items():
                    if value:
                        self.db.execute(
                            "INSERT OR REPLACE INTO secrets VALUES (?, ?)",
                            (owner, self.cipher.encrypt(value)),
                        )
                        next_secrets[owner] = value
                    else:
                        self.db.execute("DELETE FROM secrets WHERE id=?", (owner,))
                        next_secrets.pop(owner, None)
            self._secrets = next_secrets
            self._key_owners = next_key_owners
            self._setup_complete = True
            self._config = config.model_copy(deep=True)
            self.publish_discovery_policy()
            return config

    def merge_engines(self, request):
        with self.lock:
            config = merged_configuration(self.config(), request)
            owner = (
                request.target_id
                if request.credential_source == "target"
                else request.source_id
            )
            secret = "" if request.credential_source == "none" else self.secret(owner)
            return self.save(config, engine_secrets={request.target_id: secret})

    def secret(self, engine_id: str) -> str:
        return self._secrets.get(engine_id, "")

    def set_secret(self, engine_id: str, value: str):
        if engine_id == "operator":
            raise ValueError("Operator identity is separate from provider credentials")
        with self.lock:
            for engine in self._config.engines:
                if engine.id == engine_id and engine.resale_models and value != self.secret(engine_id):
                    raise Conflict("Clear resale approval before replacing the API key")
            if value:
                self.db.execute(
                    "INSERT OR REPLACE INTO secrets VALUES (?, ?)",
                    (engine_id, self.cipher.encrypt(value)),
                )
                self._secrets[engine_id] = value
            else:
                self.db.execute("DELETE FROM secrets WHERE id=?", (engine_id,))
                self._secrets.pop(engine_id, None)
            self.db.commit()

    def issue_policy_key(self, client_id: str, replace: bool) -> str:
        """Check ownership and replace credentials together, after key generation."""
        key = "mr_" + secrets.token_urlsafe(32)
        lookup = self.cipher.lookup(key)
        verifier = digest(key)
        with self.lock:
            if not any(c.id == client_id for c in self._config.clients):
                raise Conflict("This permission policy was removed. Refresh and choose another.")
            if self.has_key(client_id) and not replace:
                raise Conflict("A key already exists. Review this policy before replacing it.")
            with self.db:
                self.db.execute("DELETE FROM client_credentials WHERE client_id=?", (client_id,))
                self.db.execute("DELETE FROM client_keys WHERE client_id=?", (client_id,))
                self.db.execute(
                    "INSERT INTO client_credentials VALUES (?, ?, ?)",
                    (lookup, verifier, client_id),
                )
            self._key_owners.add(client_id)
        return key

    def issue_key(self, client_id: str) -> str:
        key = "mr_" + secrets.token_urlsafe(32)
        self.add_key(client_id, key)
        return key

    def add_key(self, client_id: str, key: str):
        verifier = digest(key)
        with self.lock:
            self.db.execute(
                "INSERT OR REPLACE INTO client_credentials VALUES (?, ?, ?)",
                (self.cipher.lookup(key), verifier, client_id),
            )
            self.db.commit()
            self._key_owners.add(client_id)

    def key_client(self, key: str) -> str | None:
        lookup = self.cipher.lookup(key)
        with self.lock:
            row = self.db.execute(
                "SELECT verifier, client_id FROM client_credentials WHERE lookup=?",
                (lookup,),
            ).fetchone()
        if row:
            if not verify(row[0], key):
                return None
            # Verification is expensive and must not hold up other requests.
            # Revocation or reassignment during that work invalidates this read.
            with self.lock:
                current = self.db.execute(
                    "SELECT verifier, client_id FROM client_credentials WHERE lookup=?",
                    (lookup,),
                ).fetchone()
                return row[1] if current == row else None
        # Existing high-entropy API keys remain valid. On their first successful
        # use, replace the legacy verifier without changing the caller's key.
        old_digest = hashlib.sha256(key.encode()).hexdigest()
        with self.lock:
            legacy = self.db.execute(
                "SELECT digest, client_id FROM client_keys WHERE digest=?",
                (old_digest,),
            ).fetchone()
        if legacy and hmac.compare_digest(legacy[0], old_digest):
            verifier = digest(key)
            with self.lock:
                with self.db:
                    self.db.execute("BEGIN IMMEDIATE")
                    current = self.db.execute(
                        "SELECT digest, client_id FROM client_keys WHERE digest=?",
                        (old_digest,),
                    ).fetchone()
                    modern = self.db.execute(
                        "SELECT lookup FROM client_credentials WHERE lookup=?",
                        (lookup,),
                    ).fetchone()
                    if current != legacy or modern:
                        return None
                    self.db.execute(
                        "INSERT INTO client_credentials VALUES (?, ?, ?)",
                        (lookup, verifier, legacy[1]),
                    )
                    self.db.execute("DELETE FROM client_keys WHERE digest=?", (old_digest,))
                self._key_owners.add(legacy[1])
                return legacy[1]
        return None

    def revoke_keys(self, client_id: str):
        with self.lock:
            self.db.execute(
                "DELETE FROM client_credentials WHERE client_id=?", (client_id,)
            )
            self.db.execute("DELETE FROM client_keys WHERE client_id=?", (client_id,))
            self.db.commit()
            self._key_owners.discard(client_id)

    def has_key(self, client_id: str) -> bool:
        return client_id in self._key_owners

    def begin_event(self, event: dict):
        with self.lock:
            self.live_ids.add(event["id"])
            self.event(event)

    def _mark_unowned(self, request_id: str):
        self.db.execute(
            f"""
            UPDATE events SET body = json_set(body,
                '$.previous_status', json_extract(body, '$.status'),
                '$.status', 'orphaned', '$.code', 'owner_missing',
                '$.orphaned_at', ?)
            WHERE id = ? AND {ACTIVE_EVENT_SQL}
            """,
            (time.time(), request_id),
        )

    def end_event(self, request_id: str):
        with self.lock, self.db:
            self.live_ids.discard(request_id)
            self._mark_unowned(request_id)

    def live_history(self):
        """Only the single serving process can attest to current ownership."""
        with self.lock:
            rows = self.db.execute(f"SELECT id FROM events WHERE {ACTIVE_EVENT_SQL}").fetchall()
            with self.db:
                for (request_id,) in rows:
                    if request_id not in self.live_ids:
                        self._mark_unowned(request_id)
            return self.events()

    def event(self, event: dict):
        with self.lock:
            self.db.execute(
                "INSERT OR REPLACE INTO events VALUES (?, ?, ?)",
                (event["id"], event["ts"], json.dumps(event)),
            )
            self.db.execute(
                f"DELETE FROM events WHERE ts < ? AND NOT COALESCE(({ACTIVE_EVENT_SQL}), 0)",
                (time.time() - 7 * 86400,),
            )
            caller = event.get("caller") or {}
            verified = (
                not self.app_verified
                and event.get("status") == "completed"
                and 200 <= (event.get("http_status") or 0) < 300
                and caller.get("identity_basis")
                and caller["identity_basis"] != "operator_test"
            )
            if verified:
                self.db.execute("INSERT OR IGNORE INTO first_app_request VALUES (1)")
            self.db.commit()
            if verified:
                self.app_verified = True

    def events_since(self, since: float) -> list[dict]:
        """Request history from ``since`` onward, oldest first, as recorded."""
        with self.lock:
            rows = self.db.execute(
                "SELECT body FROM events WHERE ts >= ? ORDER BY ts", (since,)
            ).fetchall()
        events = []
        for row in rows:
            events.append(json.loads(row[0]))
        return events

    def events(self, limit=100) -> list[dict]:
        """Show the latest requests plus any still active outside that window."""
        with self.lock:
            labels = self.caller_source_names()
            hostnames = self.discovered_source_hostnames()
            events = []
            for row in self.db.execute(
                f"""
                WITH recent AS (
                    SELECT rowid FROM events ORDER BY ts DESC LIMIT ?
                ), orphaned AS (
                    SELECT rowid FROM events WHERE json_extract(body, '$.status') = 'orphaned'
                    ORDER BY ts DESC LIMIT 20
                )
                SELECT body FROM events
                WHERE rowid IN (
                    SELECT rowid FROM recent
                    UNION SELECT rowid FROM orphaned
                    UNION
                    SELECT rowid FROM events WHERE {ACTIVE_EVENT_SQL}
                )
                ORDER BY ts DESC
                """,
                (limit,),
            ):
                event = json.loads(row[0])
                private = getattr(self, "private_event_filter", None)
                if private is not None and private(event):
                    continue
                caller = event.get("caller")
                if isinstance(caller, dict):
                    event["caller"] = self._apply_caller_source_name(
                        ensure_source_identity(caller), labels, hostnames
                    )
                events.append(event)
            return events

    def _migrate_callers(self):
        """Consolidate old auth-dependent IDs without rewriting request events."""
        with self.lock, self.db:
            # Another process may open the store while requests are arriving.
            # Reserve the write transaction before reading so no row is lost.
            self.db.execute("BEGIN IMMEDIATE")
            rows = self.db.execute(
                "SELECT id, body FROM callers ORDER BY seen, id"
            ).fetchall()
            merged = {}
            changed = False
            for old_id, body in rows:
                caller = json.loads(body)
                caller = ensure_source_identity(caller)
                identifier = caller_id(caller)
                changed |= old_id != identifier or caller.get("id") != identifier
                caller["id"] = identifier
                if identifier in merged:
                    changed = True
                    caller = merge_observations(merged[identifier], caller)
                merged[identifier] = caller
            if changed:
                self.db.execute("DELETE FROM callers")
                self.db.executemany(
                    "INSERT INTO callers VALUES (?, ?, ?)",
                    [
                        (row["id"], row["last_seen"], json.dumps(row))
                        for row in merged.values()
                    ],
                )

    def observe_caller(self, caller: dict):
        with self.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            caller = ensure_source_identity(caller)
            previous_row = self.db.execute(
                "SELECT body FROM callers WHERE id=?", (caller["id"],)
            ).fetchone()
            if previous_row:
                stored = merge_observations(json.loads(previous_row[0]), caller)
            else:
                stored = dict(caller)
                source_port = caller.get("source_port")
                source_address = caller.get("source_address")
                stored["recent_source_ports"] = (
                    [source_port] if source_port is not None else []
                )
                stored["recent_source_addresses"] = (
                    [source_address] if source_address else []
                )
            # Events describe this request even if a later observation has
            # already arrived. Only aggregate history is shared back with it.
            for field in (
                "first_seen",
                "request_count",
                "recent_source_ports",
                "recent_source_addresses",
            ):
                caller[field] = stored[field]
            self.db.execute(
                "INSERT OR REPLACE INTO callers VALUES (?, ?, ?)",
                (stored["id"], stored["last_seen"], json.dumps(stored)),
            )
            discovery = self._config.discovery
            self.db.execute(
                "DELETE FROM callers WHERE seen < ?",
                (time.time() - discovery.caller_retention_days * 86400,),
            )
            self.db.execute(
                "DELETE FROM callers WHERE id NOT IN (SELECT id FROM callers ORDER BY seen DESC LIMIT ?)",
                (discovery.caller_row_limit,),
            )

    def set_caller_source_name(self, source_key: str, name: str) -> dict:
        value = " ".join(name.split())[:100]
        with self.lock, self.db:
            records = [
                ensure_source_identity(json.loads(row[0]))
                for row in self.db.execute("SELECT body FROM callers")
            ]
            if not any(record["source_key"] == source_key for record in records):
                raise ValueError("Caller source no longer exists")
            if value:
                self.db.execute(
                    "INSERT OR REPLACE INTO caller_source_names VALUES (?, ?, ?)",
                    (source_key, value, time.time()),
                )
            else:
                self.db.execute(
                    "DELETE FROM caller_source_names WHERE source_key=?", (source_key,)
                )
            labels = self.caller_source_names()
            hostnames = self.discovered_source_hostnames()
            return next(
                self._apply_caller_source_name(record, labels, hostnames)
                for record in records
                if record["source_key"] == source_key
            )

    def caller_source_names(self) -> dict[str, str]:
        with self.lock:
            return {
                source_key: name
                for source_key, name in self.db.execute(
                    "SELECT source_key, name FROM caller_source_names"
                )
            }

    def source_identity(self, source_address: str, hints: dict[str, str]) -> dict[str, str]:
        """Build caller identity from request evidence and a saved discovery snapshot."""
        evidence = self.discovered_source_evidence().get(
            normalized_address(source_address), {}
        )
        return caller_source_identity(
            source_address,
            hints,
            hardware_address=evidence.get("hardware_address", ""),
        )

    def discovered_source_evidence(self) -> dict[str, dict[str, str]]:
        return self._caller_source_evidence.sources(
            self._config.discovery.network_interval_seconds
        )

    def discovered_source_hostnames(self) -> dict[str, str]:
        return {
            address: evidence["hostname"]
            for address, evidence in self.discovered_source_evidence().items()
            if evidence["hostname"] and evidence["hostname"] != address.casefold()
        }

    def recent_source_addresses(self, window_seconds: float | None = None) -> list[str]:
        """Distinct source addresses worth resolving. Reads only; no lookups."""
        discovery = self._config.discovery
        if window_seconds is None:
            window_seconds = discovery.caller_retention_days * 86400
        with self.lock:
            rows = self.db.execute(
                "SELECT body FROM callers WHERE seen >= ? LIMIT ?",
                (time.time() - window_seconds, discovery.caller_row_limit),
            )
            addresses = set()
            for (body,) in rows:
                try:
                    address = json.loads(body).get("source_address")
                except ValueError:
                    continue
                if address:
                    addresses.add(str(address))
            return sorted(addresses)

    def callers(self) -> list[dict]:
        with self.lock:
            labels = self.caller_source_names()
            hostnames = self.discovered_source_hostnames()
            records = []
            discovery = self._config.discovery
            for row in self.db.execute(
                "SELECT body FROM callers WHERE seen >= ? ORDER BY seen DESC LIMIT ?",
                (
                    time.time() - discovery.caller_retention_days * 86400,
                    discovery.caller_row_limit,
                ),
            ):
                caller = ensure_source_identity(json.loads(row[0]))
                records.append(self._apply_caller_source_name(caller, labels, hostnames))
            return records

    def _apply_caller_source_name(
        self, caller: dict, labels: dict[str, str], hostnames: dict[str, str]
    ) -> dict:
        caller = dict(caller)
        label = labels.get(caller["source_key"])
        if label:
            caller["source_label"] = label
            caller["source_label_source"] = "operator"
            return caller
        if caller.get("source_label_source") != "address":
            return caller
        address = normalized_address(str(caller.get("source_address", "")))
        hostname = hostnames.get(address) or self.source_names.name(address)
        if hostname:
            caller["source_label"] = hostname
            caller["source_label_source"] = "discovered_hostname"
            caller["source_hostname"] = hostname
        # The row's own name is written when the caller is first seen, before any
        # lookup has run, so an unnamed row keeps a placeholder forever. Fill it
        # here, on the read path, from the same cache the label uses. A caller who
        # reports a name of their own keeps it; only the placeholder is replaced.
        if caller.get("name") == UNNAMED_CALLER and hostname:
            caller["name"] = hostname
        return caller

    # Accounts. Rows never carry verifiers; the request path reads caches only.

    def accounts(self) -> list[dict]:
        return sorted(
            (dict(account) for account in self._accounts.values()),
            key=lambda account: account["username"],
        )

    def billing_terms(self, account_id: str) -> tuple[str, str] | None:
        """Return only the pricing inputs used to filter account destinations."""
        with self.lock:
            row = self.db.execute(
                "SELECT body FROM billing_plans WHERE account_id=?", (account_id,)
            ).fetchone()
            if row:
                plan = json.loads(row[0])
                if plan["mode"] != "off":
                    return plan["unit"], plan["currency"]
            return None

    def has_billing_plan(self, account_id: str) -> bool:
        return self.billing_terms(account_id) is not None

    def account_snapshot(self, account_id: str) -> dict | None:
        account = self._accounts.get(account_id)
        return dict(account) if account else None

    def account_by_username(self, username: str) -> dict | None:
        account_id = self._accounts_by_username.get(username)
        return self.account_snapshot(account_id) if account_id else None

    def level_account_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for account in self._accounts.values():
            counts[account["level_id"]] = counts.get(account["level_id"], 0) + 1
        return counts

    def _require_level(self, level_id: str):
        for level in self._config.account_levels:
            if level.id == level_id:
                return level
        raise ValueError("Level does not exist")

    def _require_account(self, account_id: str):
        if account_id not in self._accounts:
            raise ValueError("Account does not exist")

    @staticmethod
    def _account_name(name: str) -> str:
        # The name becomes the derived Client's name, which NamedRecord bounds.
        name = name.strip()
        if not name or len(name) > 100:
            raise ValueError("Choose a name of 1 to 100 characters")
        return name

    def account_email(self, account_id: str) -> str:
        with self.lock:
            row = self.db.execute(
                "SELECT address FROM account_emails WHERE account_id=?", (account_id,)
            ).fetchone()
            return self.cipher.decrypt(row[0]) if row else ""

    def _set_account_email(self, account_id: str, email: str) -> None:
        self.db.execute("DELETE FROM account_emails WHERE account_id=?", (account_id,))
        if email:
            self.db.execute(
                "INSERT INTO account_emails VALUES (?, ?)",
                (account_id, self.cipher.encrypt(email)),
            )

    def create_account(self, username: str, name: str, level_id: str, *, email="") -> dict:
        name = self._account_name(name)
        with self.lock:
            if self._require_level(level_id).closed_to_new:
                raise ValueError("This level is closed to new members")
            if username in self._accounts_by_username:
                raise ValueError("Username is already taken")
            # Account ids double as principal ids next to clients and levels.
            taken = (
                {client.id for client in self._config.clients}
                | {level.id for level in self._config.account_levels}
                | set(self._accounts)
            )
            account_id = uuid4().hex
            if account_id in taken:
                account_id = uuid4().hex
                if account_id in taken:
                    raise ValueError("Identifier collides with an existing record")
            with self.db:
                self.db.execute(
                    "INSERT INTO accounts VALUES (?, ?, ?, ?, 'pending', ?, NULL, NULL)",
                    (account_id, username, name, level_id, time.time()),
                )
                if email:
                    self._set_account_email(account_id, email)
            self._load_account_caches()
            return self.account_snapshot(account_id)

    def update_account(
        self, account_id: str, *, name=None, level_id=None, status=None, email=None
    ) -> dict:
        if status is not None and status not in ACCOUNT_STATUSES:
            raise ValueError("Unknown account status")
        if name is not None:
            name = self._account_name(name)
        with self.lock:
            self._require_account(account_id)
            if level_id is not None:
                level = self._require_level(level_id)
                if level.closed_to_new and level_id != self._accounts[account_id]["level_id"]:
                    raise ValueError("This level is closed to new members")
                if level.access_type == "vip" and self.has_billing_plan(account_id):
                    raise ValueError("Close billing before moving this account to VIP.")
            with self.db:
                for column, value in (
                    ("name", name),
                    ("level_id", level_id),
                    ("status", status),
                ):
                    if value is not None:
                        self.db.execute(
                            f"UPDATE accounts SET {column}=? WHERE id=?",
                            (value, account_id),
                        )
                if email is not None and email != self.account_email(account_id):
                    self._set_account_email(account_id, email)
                    self.db.execute(
                        "DELETE FROM account_activations WHERE account_id=?", (account_id,)
                    )
                if status == "suspended":
                    self.db.execute(
                        "DELETE FROM portal_sessions WHERE account_id=?", (account_id,)
                    )
            self._load_account_caches()
            return self.account_snapshot(account_id)

    def delete_account(self, account_id: str) -> None:
        with self.lock:
            key_ids = [
                row[0]
                for row in self.db.execute(
                    "SELECT id FROM account_keys WHERE account_id=?", (account_id,)
                )
            ]
            with self.db:
                if self.db.execute("SELECT 1 FROM billing_plans WHERE account_id=?", (account_id,)).fetchone():
                    raise ValueError("Close billing before deleting this account.")
                self.db.execute("DELETE FROM accounts WHERE id=?", (account_id,))
                for table in (
                    "billing_ledger",
                    "billing_orders",
                    "account_credentials",
                    "account_emails",
                    "account_activations",
                    "account_authenticators",
                    "account_keys",
                    "portal_sessions",
                    "desktop_setups",
                    "registered_devices",
                    "usage_windows",
                ):
                    self.db.execute(
                        f"DELETE FROM {table} WHERE account_id=?", (account_id,)
                    )
            for key_id in key_ids:
                self._key_touched.pop(key_id, None)
            self._load_account_caches()

    # Activation links and passwords.

    def issue_activation(
        self, account_id: str, purpose: str, *, recover_factor: bool = False
    ) -> tuple[str, float]:
        if purpose not in ACTIVATION_PURPOSES:
            raise ValueError("Unknown activation purpose")
        # The full token, including its purpose prefix, is bound to the
        # account by its stored digest. Only operator recovery issues mrf_.
        if recover_factor and purpose != "reset":
            raise ValueError("Recovery requires an active account")
        prefix = "mra_"
        if recover_factor:
            prefix = RECOVERY_PREFIX
        elif purpose == "reset":
            prefix = "mrr_"
        token = prefix + secrets.token_urlsafe(32)
        expires = time.time() + (900 if recover_factor else ACTIVATION_SECONDS)
        with self.lock:
            self._require_account(account_id)
            with self.db:
                self.db.execute(
                    "DELETE FROM account_activations WHERE account_id=?", (account_id,)
                )
                self.db.execute(
                    "INSERT INTO account_activations VALUES (?, ?, ?, ?)",
                    (token_digest(token), account_id, expires, purpose),
                )
                self.db.execute(
                    "DELETE FROM portal_sessions WHERE account_id=?", (account_id,)
                )
        return token, expires

    def _usable_activation(self, token: str) -> str | None:
        """The account behind an unexpired link of an unsuspended account; caller holds the lock."""
        row = self.db.execute(
            "SELECT a.account_id FROM account_activations a JOIN accounts ON accounts.id = a.account_id"
            " WHERE a.digest=? AND a.expires > ? AND accounts.status != 'suspended'",
            (token_digest(token), time.time()),
        ).fetchone()
        return row[0] if row else None

    def activate_account(self, token: str, verifier: str) -> str | None:
        """Consume a link and set the password in one transaction; None when unusable."""
        with self.lock:
            with self.db:
                account_id = self._usable_activation(token)
                if account_id is None:
                    return None
                if token.startswith(RECOVERY_PREFIX):
                    self.db.execute(
                        "DELETE FROM account_authenticators WHERE account_id=?", (account_id,)
                    )
                now = time.time()
                self.db.execute(
                    "INSERT OR REPLACE INTO account_credentials VALUES (?, ?, ?)",
                    (account_id, verifier, now),
                )
                self.db.execute(
                    "UPDATE accounts SET status='active', activated_at=COALESCE(activated_at, ?) WHERE id=?",
                    (now, account_id),
                )
                self.db.execute(
                    "DELETE FROM account_activations WHERE account_id=?", (account_id,)
                )
                self.db.execute(
                    "DELETE FROM portal_sessions WHERE account_id=?", (account_id,)
                )
            self._load_account_caches()
            return account_id

    def activation_account(self, token: str) -> str | None:
        """The account a link would activate, without consuming the link."""
        with self.lock:
            return self._usable_activation(token)

    def activation_for(self, account_id: str) -> dict | None:
        with self.lock:
            row = self.db.execute(
                "SELECT expires, purpose FROM account_activations WHERE account_id=?",
                (account_id,),
            ).fetchone()
        return {"expires": row[0], "purpose": row[1]} if row else None

    def clear_activation(self, account_id: str) -> None:
        with self.lock, self.db:
            self.db.execute(
                "DELETE FROM account_activations WHERE account_id=?", (account_id,)
            )

    def authenticator_enabled(self, account_id: str) -> bool:
        with self.lock:
            row = self.db.execute(
                "SELECT 1 FROM account_authenticators WHERE account_id=?", (account_id,)
            ).fetchone()
            return row is not None

    def account_verifier(self, account_id: str) -> str | None:
        with self.lock:
            row = self.db.execute(
                "SELECT verifier FROM account_credentials WHERE account_id=?",
                (account_id,),
            ).fetchone()
        return row[0] if row else None

    def set_account_verifier(self, account_id: str, verifier: str) -> None:
        with self.lock:
            self._require_account(account_id)
            with self.db:
                self.db.execute(
                    "INSERT OR REPLACE INTO account_credentials VALUES (?, ?, ?)",
                    (account_id, verifier, time.time()),
                )

    def touch_login(self, account_id: str) -> None:
        with self.lock:
            with self.db:
                self.db.execute(
                    "UPDATE accounts SET last_login=? WHERE id=?",
                    (time.time(), account_id),
                )
            self._load_account_caches()

    # Account keys use the client-key scheme: keyed lookup index, argon2 verifier.

    def issue_desktop_setup(self, account_id, session, platform, route):
        token = "setup_" + secrets.token_urlsafe(32)
        now = time.time()
        with self.lock, self.db:
            row = self.db.execute(
                "SELECT expires FROM portal_sessions WHERE digest=? AND account_id=? AND expires>?",
                (session, account_id, now),
            ).fetchone()
            if not row:
                raise ValueError("Sign in again to download the app")
            expires = min(row[0], now + 1800)
            self.db.execute("DELETE FROM desktop_setups WHERE expires<=?", (now,))
            self.db.execute(
                "INSERT OR REPLACE INTO desktop_setups VALUES (?, ?, ?, ?, ?, ?)",
                (token_digest(token), session, account_id, platform, route, expires),
            )
        return token, expires

    def desktop_setup(self, token):
        with self.lock:
            now = time.time()
            row = self.db.execute(
                """SELECT d.account_id, d.platform, d.route
                   FROM desktop_setups d JOIN portal_sessions s ON s.digest=d.session
                   JOIN accounts a ON a.id=d.account_id
                   WHERE d.digest=? AND s.account_id=d.account_id AND a.status='active'
                   AND s.expires>? AND d.expires>?""",
                (token_digest(token), now, now),
            ).fetchone()
            return tuple(row) if row and self._config.accounts.enabled else None

    def create_account_key(
        self, account_id: str, name: str, *, setup_token=None
    ) -> tuple[str, dict]:
        key = "mru_" + secrets.token_urlsafe(32)
        verifier = digest(key)
        with self.lock, self.db:
            if setup_token is not None:
                now = time.time()
                consumed = self.db.execute(
                    """DELETE FROM desktop_setups WHERE digest=? AND account_id=?
                       AND expires>? AND session IN (
                           SELECT digest FROM portal_sessions WHERE account_id=? AND expires>?
                       ) AND account_id IN (SELECT id FROM accounts WHERE status='active')""",
                    (token_digest(setup_token), account_id, now, account_id, now),
                )
                if consumed.rowcount != 1 or not self._config.accounts.enabled:
                    raise LookupError("Setup unavailable")
            self._require_account(account_id)
            names = [
                row[0]
                for row in self.db.execute(
                    "SELECT name FROM account_keys WHERE account_id=?", (account_id,)
                )
            ]
            if len(names) >= MAX_ACCOUNT_KEYS:
                raise ValueError(
                    f"This account already has {MAX_ACCOUNT_KEYS} keys. Revoke one first."
                )
            if name in names:
                raise ValueError("A key with this name already exists")
            record = {
                "id": uuid4().hex,
                "name": name,
                "created": time.time(),
                "last_used": None,
            }
            self.db.execute(
                "INSERT INTO account_keys VALUES (?, ?, ?, ?, ?, ?, NULL)",
                (
                    record["id"],
                    account_id,
                    name,
                    self.cipher.lookup(key),
                    verifier,
                    record["created"],
                ),
            )
        return key, record

    def account_key(self, key: str) -> dict | None:
        lookup = self.cipher.lookup(key)
        query = "SELECT id, account_id, name, verifier FROM account_keys WHERE lookup=?"
        with self.lock:
            row = self.db.execute(query, (lookup,)).fetchone()
        if not row or not verify(row[3], key):
            return None
        key_id = row[0]
        with self.lock:
            # Verification is expensive and must not hold up other requests.
            # Revocation or account deletion during that work invalidates this read.
            if self.db.execute(query, (lookup,)).fetchone() != row:
                return None
            # last_used is informational; one write per minute per key bounds
            # the storage cost of a busy key.
            touched = self._key_touched.get(key_id)
            now = time.monotonic()
            if touched is None or now - touched > KEY_TOUCH_SECONDS:
                self.db.execute(
                    "UPDATE account_keys SET last_used=? WHERE id=?",
                    (time.time(), key_id),
                )
                self.db.commit()
                self._key_touched[key_id] = now
        return {"account_id": row[1], "key_id": key_id, "key_name": row[2]}

    def account_keys(self, account_id: str) -> list[dict]:
        with self.lock:
            return [
                {"id": row[0], "name": row[1], "created": row[2], "last_used": row[3]}
                for row in self.db.execute(
                    "SELECT id, name, created, last_used FROM account_keys WHERE account_id=? ORDER BY created",
                    (account_id,),
                )
            ]

    def revoke_account_key(self, account_id: str, key_id: str) -> bool:
        with self.lock:
            with self.db:
                removed = self.db.execute(
                    "DELETE FROM account_keys WHERE id=? AND account_id=?",
                    (key_id, account_id),
                ).rowcount
            self._key_touched.pop(key_id, None)
            return removed > 0

    # Portal sessions: separate table from operator sessions, never shared.

    def portal_sessions(self) -> dict[str, tuple[str, float]]:
        with self.lock:
            with self.db:
                self.db.execute(
                    "DELETE FROM portal_sessions WHERE expires <= ?", (time.time(),)
                )
            return {
                row[0]: (row[1], row[2])
                for row in self.db.execute(
                    "SELECT digest, account_id, expires FROM portal_sessions ORDER BY expires DESC LIMIT 1024"
                )
            }

    def save_portal_session(self, digest: str, account_id: str, expires: float):
        with self.lock, self.db:
            # Same sweep as operator sessions: a saved table is a live-session table.
            self.db.execute(
                "DELETE FROM portal_sessions WHERE expires <= ?", (time.time(),)
            )
            self.db.execute(
                "INSERT OR REPLACE INTO portal_sessions VALUES (?, ?, ?, ?)",
                (digest, account_id, expires, time.time()),
            )

    def revoke_portal_session(self, digest: str) -> None:
        with self.lock, self.db:
            self.db.execute("DELETE FROM portal_sessions WHERE digest=?", (digest,))

    def revoke_account_sessions(self, account_id: str) -> None:
        with self.lock, self.db:
            self.db.execute(
                "DELETE FROM portal_sessions WHERE account_id=?", (account_id,)
            )

    # Registered devices: one canonical host address each, globally unique.

    def register_device(self, account_id: str, address: str, name: str) -> dict:
        # An IPv4-mapped IPv6 literal names the same host as its IPv4 form;
        # storing the unmapped form keeps the address unique across both.
        parsed = ipaddress.ip_address(address)
        address = str(getattr(parsed, "ipv4_mapped", None) or parsed)
        with self.lock:
            self._require_account(account_id)
            if address in self._devices_by_address:
                raise ValueError("This address is already registered")
            owned = sum(
                1 for device in self._devices.values() if device["account_id"] == account_id
            )
            if owned >= MAX_ACCOUNT_DEVICES:
                raise ValueError(
                    f"This account already has {MAX_ACCOUNT_DEVICES} registered devices"
                )
            device_id = uuid4().hex
            with self.db:
                self.db.execute(
                    "INSERT INTO registered_devices VALUES (?, ?, ?, ?, 1, ?, NULL)",
                    (device_id, account_id, address, name, time.time()),
                )
            self._load_account_caches()
            return self.device_snapshot(device_id)

    def devices(self) -> list[dict]:
        return sorted(
            (dict(device) for device in self._devices.values()),
            key=lambda device: device["created"],
        )

    def devices_for(self, account_id: str) -> list[dict]:
        return [
            device for device in self.devices() if device["account_id"] == account_id
        ]

    def device_at(self, address: str) -> dict | None:
        device = self._devices_by_address.get(address)
        return dict(device) if device else None

    def device_snapshot(self, device_id: str) -> dict | None:
        device = self._devices.get(device_id)
        return dict(device) if device else None

    def set_device_enabled(self, device_id: str, enabled: bool) -> dict | None:
        with self.lock:
            if device_id not in self._devices:
                return None
            with self.db:
                self.db.execute(
                    "UPDATE registered_devices SET enabled=? WHERE id=?",
                    (1 if enabled else 0, device_id),
                )
            self._load_account_caches()
            return self.device_snapshot(device_id)

    def remove_device(self, device_id: str, account_id: str | None = None) -> bool:
        with self.lock:
            with self.db:
                if account_id is None:
                    removed = self.db.execute(
                        "DELETE FROM registered_devices WHERE id=?", (device_id,)
                    ).rowcount
                else:
                    removed = self.db.execute(
                        "DELETE FROM registered_devices WHERE id=? AND account_id=?",
                        (device_id, account_id),
                    ).rowcount
            self._load_account_caches()
            return removed > 0

    def touch_device(self, device_id: str) -> None:
        with self.lock:
            with self.db:
                self.db.execute(
                    "UPDATE registered_devices SET last_matched=? WHERE id=?",
                    (time.time(), device_id),
                )
            self._load_account_caches()

    # Usage windows hold token counts only, never request or response content.

    def record_usage(
        self,
        account_id: str,
        window_start: float,
        window_seconds: int,
        prompt_tokens: int,
        completion_tokens: int,
        estimated_tokens: int,
    ) -> None:
        with self.lock:
            # A request settling after its account was deleted must not
            # resurrect a usage row for it.
            if account_id not in self._accounts:
                return
            with self.db:
                self.db.execute(
                    "INSERT INTO usage_windows VALUES (?, ?, ?, ?, ?, ?, 1)"
                    " ON CONFLICT(account_id, window_start, window_seconds) DO UPDATE SET"
                    " prompt_tokens = prompt_tokens + excluded.prompt_tokens,"
                    " completion_tokens = completion_tokens + excluded.completion_tokens,"
                    " estimated_tokens = estimated_tokens + excluded.estimated_tokens,"
                    " requests = requests + 1",
                    (
                        account_id,
                        window_start,
                        window_seconds,
                        prompt_tokens,
                        completion_tokens,
                        estimated_tokens,
                    ),
                )
                self.db.execute(
                    "DELETE FROM usage_windows WHERE window_start + window_seconds < ?",
                    (time.time() - USAGE_RETENTION_SECONDS,),
                )

    def usage_windows(self, account_id: str, days: int = 7) -> list[dict]:
        with self.lock:
            return [
                dict(zip(USAGE_FIELDS, row))
                for row in self.db.execute(
                    "SELECT account_id, window_start, window_seconds, prompt_tokens, completion_tokens, estimated_tokens, requests"
                    " FROM usage_windows WHERE account_id=? AND window_start + window_seconds > ? ORDER BY window_start DESC",
                    (account_id, time.time() - days * 86400),
                )
            ]

    def record_principal_usage(
        self,
        principal: str,
        kind: str,
        label: str,
        login: str,
        window_start: float,
        window_seconds: int,
        prompt_tokens: int,
        completion_tokens: int,
        estimated_tokens: int,
    ) -> None:
        """Add one request's tokens to a principal's window. Never content."""
        with self.lock:
            with self.db:
                self.db.execute(
                    "INSERT INTO principal_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)"
                    " ON CONFLICT(principal, window_start, window_seconds) DO UPDATE SET"
                    " prompt_tokens = prompt_tokens + excluded.prompt_tokens,"
                    " completion_tokens = completion_tokens + excluded.completion_tokens,"
                    " estimated_tokens = estimated_tokens + excluded.estimated_tokens,"
                    " requests = requests + 1,"
                    " label = excluded.label,"
                    " login = CASE WHEN excluded.login <> '' THEN excluded.login ELSE login END",
                    (principal, kind, label, login, window_start, window_seconds,
                     prompt_tokens, completion_tokens, estimated_tokens),
                )

    def principal_usage(self, days: int = 7, kind: str = "") -> list[dict]:
        """Totals per principal over a window, newest windows included."""
        cutoff = time.time() - days * 86400
        sql = (
            "SELECT principal, kind, label, login, window_start, window_seconds,"
            " prompt_tokens, completion_tokens, estimated_tokens, requests"
            " FROM principal_usage WHERE window_start + window_seconds > ?"
        )
        args = [cutoff]
        if kind:
            sql += " AND kind = ?"
            args.append(kind)
        sql += " ORDER BY window_start DESC"
        with self.lock:
            rows = self.db.execute(sql, args).fetchall()
        totals: dict[str, dict] = {}
        for row in rows:
            key = row[0]
            entry = totals.get(key)
            if entry is None:
                entry = totals[key] = {
                    "principal": row[0], "kind": row[1], "label": row[2],
                    "login": row[3], "prompt_tokens": 0, "completion_tokens": 0,
                    "estimated_tokens": 0, "requests": 0, "windows": 0,
                    "first_window": row[4], "last_window": row[4],
                }
            entry["prompt_tokens"] += row[6]
            entry["completion_tokens"] += row[7]
            entry["estimated_tokens"] += row[8]
            entry["requests"] += row[9]
            entry["windows"] += 1
            entry["first_window"] = min(entry["first_window"], row[4])
            entry["last_window"] = max(entry["last_window"], row[4])
            if row[3] and not entry["login"]:
                entry["login"] = row[3]
        for entry in totals.values():
            entry["total_tokens"] = (
                entry["prompt_tokens"]
                + entry["completion_tokens"]
                + entry["estimated_tokens"]
            )
        return sorted(totals.values(), key=lambda e: -e["total_tokens"])

    def record_caller_usage(
        self,
        source_key: str,
        label: str,
        login: str,
        window_start: float,
        window_seconds: int,
        prompt_tokens: int,
        completion_tokens: int,
        estimated_tokens: int,
    ) -> None:
        """Add one request to a caller source's daily window and lifetime total."""
        now = time.time()
        with self.lock:
            with self.db:
                self.db.execute(
                    "INSERT INTO caller_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)"
                    " ON CONFLICT(source_key, window_start, window_seconds) DO UPDATE SET"
                    " prompt_tokens = prompt_tokens + excluded.prompt_tokens,"
                    " completion_tokens = completion_tokens + excluded.completion_tokens,"
                    " estimated_tokens = estimated_tokens + excluded.estimated_tokens,"
                    " requests = requests + 1,"
                    " label = excluded.label,"
                    " login = CASE WHEN excluded.login <> '' THEN excluded.login ELSE login END",
                    (
                        source_key,
                        label,
                        login,
                        window_start,
                        window_seconds,
                        prompt_tokens,
                        completion_tokens,
                        estimated_tokens,
                    ),
                )
                self.db.execute(
                    "DELETE FROM caller_usage WHERE window_start + window_seconds < ?",
                    (now - USAGE_RETENTION_SECONDS,),
                )
                self.db.execute(
                    "INSERT INTO caller_totals VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)"
                    " ON CONFLICT(source_key) DO UPDATE SET"
                    " prompt_tokens = prompt_tokens + excluded.prompt_tokens,"
                    " completion_tokens = completion_tokens + excluded.completion_tokens,"
                    " estimated_tokens = estimated_tokens + excluded.estimated_tokens,"
                    " requests = requests + 1,"
                    " label = excluded.label,"
                    " login = CASE WHEN excluded.login <> '' THEN excluded.login ELSE login END,"
                    " last_seen = excluded.last_seen",
                    (
                        source_key,
                        label,
                        login,
                        prompt_tokens,
                        completion_tokens,
                        estimated_tokens,
                        now,
                        now,
                    ),
                )

    @staticmethod
    def _usage_totals(prompt_tokens, completion_tokens, estimated_tokens, requests):
        prompt = int(prompt_tokens or 0)
        completion = int(completion_tokens or 0)
        estimated = int(estimated_tokens or 0)
        return {
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "estimated_tokens": estimated,
            "requests": int(requests or 0),
            "total_tokens": prompt + completion + estimated,
        }

    @staticmethod
    def _empty_usage_totals():
        return Store._usage_totals(0, 0, 0, 0)

    def caller_usage_ranges(self, now: float | None = None) -> dict:
        """Token totals per caller source for day, week, 30 days and all time."""
        if now is None:
            now = time.time()
        day_start = window_start(now, REPORTING_WINDOW_SECONDS)
        ranges = {
            "day": day_start,
            "week": day_start - 6 * REPORTING_WINDOW_SECONDS,
            "month": day_start - 29 * REPORTING_WINDOW_SECONDS,
        }
        with self.lock:
            callers = {}
            for row in self.db.execute(
                "SELECT source_key, label, login, prompt_tokens, completion_tokens,"
                " estimated_tokens, requests, first_seen, last_seen FROM caller_totals"
            ):
                source_key = row[0]
                callers[source_key] = {
                    "source_key": source_key,
                    "label": row[1],
                    "login": row[2],
                    "first_seen": row[7],
                    "last_seen": row[8],
                    "day": self._empty_usage_totals(),
                    "week": self._empty_usage_totals(),
                    "month": self._empty_usage_totals(),
                    "all_time": self._usage_totals(row[3], row[4], row[5], row[6]),
                }
            for name, start in ranges.items():
                rows = self.db.execute(
                    "SELECT source_key, label, login, SUM(prompt_tokens),"
                    " SUM(completion_tokens), SUM(estimated_tokens), SUM(requests)"
                    " FROM caller_usage WHERE window_start >= ? GROUP BY source_key",
                    (start,),
                ).fetchall()
                for row in rows:
                    source_key = row[0]
                    entry = callers.get(source_key)
                    if entry is None:
                        entry = callers[source_key] = {
                            "source_key": source_key,
                            "label": row[1],
                            "login": row[2],
                            "first_seen": None,
                            "last_seen": None,
                            "day": self._empty_usage_totals(),
                            "week": self._empty_usage_totals(),
                            "month": self._empty_usage_totals(),
                            "all_time": self._empty_usage_totals(),
                        }
                    entry[name] = self._usage_totals(row[3], row[4], row[5], row[6])
        ordered = sorted(
            callers.values(),
            key=lambda entry: (-entry["all_time"]["total_tokens"], entry["label"]),
        )
        accounting_since = min(
            (entry["first_seen"] for entry in ordered if entry["first_seen"] is not None),
            default=None,
        )
        return {
            "generated_at": now,
            "accounting_since": accounting_since,
            "callers": ordered,
        }

    @staticmethod
    def _add_usage_totals(left, right):
        return {
            "prompt_tokens": left["prompt_tokens"] + right["prompt_tokens"],
            "completion_tokens": left["completion_tokens"] + right["completion_tokens"],
            "estimated_tokens": left["estimated_tokens"] + right["estimated_tokens"],
            "requests": left["requests"] + right["requests"],
            "total_tokens": left["total_tokens"] + right["total_tokens"],
        }

    @staticmethod
    def _range_starts(now: float) -> dict[str, float]:
        day_start = window_start(now, REPORTING_WINDOW_SECONDS)
        return {
            "day": day_start,
            "week": day_start - 6 * REPORTING_WINDOW_SECONDS,
            "month": day_start - 29 * REPORTING_WINDOW_SECONDS,
        }

    @staticmethod
    def _empty_ranges() -> dict[str, dict]:
        return {
            "day": Store._empty_usage_totals(),
            "week": Store._empty_usage_totals(),
            "month": Store._empty_usage_totals(),
            "all_time": Store._empty_usage_totals(),
        }

    @staticmethod
    def _fold_window(ranges: dict, window_start_value: float, totals: dict,
                     starts: dict[str, float]) -> None:
        # Every window is part of all time; it joins a shorter range only
        # when its day falls inside that range.
        ranges["all_time"] = Store._add_usage_totals(ranges["all_time"], totals)
        for name in ("day", "week", "month"):
            if window_start_value >= starts[name]:
                ranges[name] = Store._add_usage_totals(ranges[name], totals)

    def record_model_usage(
        self,
        principal: str,
        source_key: str,
        model: str,
        window_start: float,
        window_seconds: int,
        prompt_tokens: int,
        completion_tokens: int,
        estimated_tokens: int,
        *, alias: str | None = None,
    ) -> None:
        """Add one request's tokens to a principal/source/model window."""
        with self.lock:
            with self.db:
                self.db.execute(
                    "INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)"
                    " ON CONFLICT(principal, source_key, model, window_start, window_seconds)"
                    " DO UPDATE SET"
                    " prompt_tokens = prompt_tokens + excluded.prompt_tokens,"
                    " completion_tokens = completion_tokens + excluded.completion_tokens,"
                    " estimated_tokens = estimated_tokens + excluded.estimated_tokens,"
                    " requests = requests + 1",
                    (principal, source_key, model, window_start, window_seconds,
                     prompt_tokens, completion_tokens, estimated_tokens),
                )
                self.db.execute(
                    "DELETE FROM model_usage WHERE window_start + window_seconds < ?",
                    (time.time() - USAGE_RETENTION_SECONDS,),
                )
                if alias and principal.startswith("account:"):
                    self.db.execute(
                        "INSERT INTO private_model_usage VALUES(?,?,?,?,?,?,?,1)"
                        " ON CONFLICT(principal,model,alias,window_start) DO UPDATE SET"
                        " prompt=prompt+excluded.prompt, completion=completion+excluded.completion,"
                        " estimated=estimated+excluded.estimated, requests=requests+1",
                        (principal, model, alias, window_start, prompt_tokens, completion_tokens, estimated_tokens),
                    )
                    self.db.execute("DELETE FROM private_model_usage WHERE window_start < ?",
                                    (time.time()-USAGE_RETENTION_SECONDS-window_seconds,))

    def private_model_ranges(self, principal, now):
        starts = self._range_starts(now)
        with self.lock:
            rows = self.db.execute(
                "SELECT model,alias,window_start,prompt,completion,estimated,requests"
                " FROM private_model_usage WHERE principal=? AND window_start>=?",
                (principal, starts["month"]),
            ).fetchall()
        grouped = {}
        for model, alias, start, prompt, completion, estimated, count in rows:
            key = (model, alias)
            if key not in grouped:
                grouped[key] = self._empty_ranges()
            totals = self._usage_totals(prompt, completion, estimated, count)
            self._fold_window(grouped[key], start, totals, starts)
        return grouped

    def record_key_usage(
        self,
        account_id: str,
        key_id: str,
        window_start: float,
        window_seconds: int,
        prompt_tokens: int,
        completion_tokens: int,
        estimated_tokens: int,
    ) -> None:
        """Add one request's tokens to an account API key's window."""
        with self.lock:
            with self.db:
                self.db.execute(
                    "INSERT INTO key_usage VALUES (?, ?, ?, ?, ?, ?, ?, 1)"
                    " ON CONFLICT(account_id, key_id, window_start, window_seconds) DO UPDATE SET"
                    " prompt_tokens = prompt_tokens + excluded.prompt_tokens,"
                    " completion_tokens = completion_tokens + excluded.completion_tokens,"
                    " estimated_tokens = estimated_tokens + excluded.estimated_tokens,"
                    " requests = requests + 1",
                    (account_id, key_id, window_start, window_seconds,
                     prompt_tokens, completion_tokens, estimated_tokens),
                )
                self.db.execute(
                    "DELETE FROM key_usage WHERE window_start + window_seconds < ?",
                    (time.time() - USAGE_RETENTION_SECONDS,),
                )

    def principal_usage_ranges(self, principal: str, now: float | None = None) -> dict:
        """Day, week, 30 days and all time totals for one principal."""
        if now is None:
            now = time.time()
        starts = self._range_starts(now)
        ranges = self._empty_ranges()
        with self.lock:
            rows = self.db.execute(
                "SELECT window_start, prompt_tokens, completion_tokens,"
                " estimated_tokens, requests FROM principal_usage WHERE principal=?",
                (principal,),
            ).fetchall()
        for row in rows:
            totals = self._usage_totals(row[1], row[2], row[3], row[4])
            self._fold_window(ranges, row[0], totals, starts)
        return ranges

    def account_usage_ranges(self, account_id: str, now: float | None = None) -> dict:
        return self.principal_usage_ranges("account:" + account_id, now)

    def model_usage_ranges(self, now: float | None = None,
                           principal: str = "",
                           source_key: str = "") -> list[dict]:
        """Per-model token totals, ordered by all-time spend."""
        if now is None:
            now = time.time()
        starts = self._range_starts(now)
        sql = (
            "SELECT model, window_start, prompt_tokens, completion_tokens,"
            " estimated_tokens, requests FROM model_usage WHERE window_start >= ?"
        )
        args: list = [starts["month"]]
        if principal:
            sql += " AND principal = ?"
            args.append(principal)
        if source_key:
            sql += " AND source_key = ?"
            args.append(source_key)
        with self.lock:
            rows = self.db.execute(sql, args).fetchall()
        models: dict[str, dict] = {}
        for row in rows:
            entry = models.get(row[0])
            if entry is None:
                entry = models[row[0]] = {"model": row[0], **self._empty_ranges()}
            totals = self._usage_totals(row[2], row[3], row[4], row[5])
            self._fold_window(entry, row[1], totals, starts)
        ordered = sorted(
            models.values(),
            key=lambda entry: (-entry["all_time"]["total_tokens"], entry["model"]),
        )
        return ordered

    def key_usage_ranges(self, account_id: str, now: float | None = None) -> list[dict]:
        """Per-key token totals for one account."""
        if now is None:
            now = time.time()
        starts = self._range_starts(now)
        with self.lock:
            rows = self.db.execute(
                "SELECT key_id, window_start, prompt_tokens, completion_tokens,"
                " estimated_tokens, requests FROM key_usage"
                " WHERE account_id=? AND window_start >= ?",
                (account_id, starts["month"]),
            ).fetchall()
        keys: dict[str, dict] = {}
        for row in rows:
            entry = keys.get(row[0])
            if entry is None:
                entry = keys[row[0]] = {"key_id": row[0], **self._empty_ranges()}
            totals = self._usage_totals(row[2], row[3], row[4], row[5])
            self._fold_window(entry, row[1], totals, starts)
        ordered = sorted(
            keys.values(),
            key=lambda entry: (-entry["all_time"]["total_tokens"], entry["key_id"]),
        )
        return ordered

    def backfill_caller_usage(self) -> None:
        """Seed the caller ledger from retained events once, before serving."""
        with self.lock:
            existing = self.db.execute(
                "SELECT COUNT(*) FROM caller_totals"
            ).fetchone()[0]
            if existing:
                return
            cutoff = time.time() - 7 * 86400
            rows = self.db.execute(
                "SELECT ts, body FROM events WHERE ts >= ?"
                " AND json_extract(body, '$.usage') IS NOT NULL ORDER BY ts ASC",
                (cutoff,),
            ).fetchall()
            windows = {}
            totals = {}
            for ts, body in rows:
                try:
                    event = json.loads(body)
                except (ValueError, TypeError):
                    continue
                usage = event.get("usage") or {}
                prompt = usage.get("prompt_tokens", 0) or 0
                completion = usage.get("completion_tokens", 0) or 0
                if prompt + completion <= 0:
                    continue
                estimated = bool(usage.get("estimated"))
                if estimated:
                    prompt_tokens = 0
                    completion_tokens = 0
                    estimated_tokens = prompt + completion
                else:
                    prompt_tokens = prompt
                    completion_tokens = completion
                    estimated_tokens = 0
                caller = event.get("caller") or {}
                source_key = caller.get("source_key") or (
                    "addr:" + str(caller.get("source_address") or "")
                )
                if source_key == "addr:":
                    continue
                label = caller.get("source_label") or caller.get("name") or source_key
                login = caller.get("source_login") or ""
                start = window_start(ts, REPORTING_WINDOW_SECONDS)
                key = (source_key, start)
                entry = windows.get(key)
                if entry is None:
                    entry = windows[key] = {
                        "label": label,
                        "login": login,
                        "prompt_tokens": 0,
                        "completion_tokens": 0,
                        "estimated_tokens": 0,
                        "requests": 0,
                    }
                entry["label"] = label
                if login:
                    entry["login"] = login
                entry["prompt_tokens"] += prompt_tokens
                entry["completion_tokens"] += completion_tokens
                entry["estimated_tokens"] += estimated_tokens
                entry["requests"] += 1
                total = totals.get(source_key)
                if total is None:
                    total = totals[source_key] = {
                        "label": label,
                        "login": login,
                        "prompt_tokens": 0,
                        "completion_tokens": 0,
                        "estimated_tokens": 0,
                        "requests": 0,
                        "first_seen": ts,
                        "last_seen": ts,
                    }
                total["label"] = label
                if login:
                    total["login"] = login
                total["prompt_tokens"] += prompt_tokens
                total["completion_tokens"] += completion_tokens
                total["estimated_tokens"] += estimated_tokens
                total["requests"] += 1
                total["first_seen"] = min(total["first_seen"], ts)
                total["last_seen"] = max(total["last_seen"], ts)
            with self.db:
                self.db.execute("DELETE FROM caller_usage")
                for (source_key, start), entry in windows.items():
                    self.db.execute(
                        "INSERT INTO caller_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            source_key,
                            entry["label"],
                            entry["login"],
                            start,
                            REPORTING_WINDOW_SECONDS,
                            entry["prompt_tokens"],
                            entry["completion_tokens"],
                            entry["estimated_tokens"],
                            entry["requests"],
                        ),
                    )
                for source_key, total in totals.items():
                    self.db.execute(
                        "INSERT INTO caller_totals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            source_key,
                            total["label"],
                            total["login"],
                            total["prompt_tokens"],
                            total["completion_tokens"],
                            total["estimated_tokens"],
                            total["requests"],
                            total["first_seen"],
                            total["last_seen"],
                        ),
                    )

    def open_usage_windows(self, now: float) -> list[dict]:
        with self.lock:
            return [
                dict(zip(USAGE_FIELDS, row))
                for row in self.db.execute(
                    "SELECT account_id, window_start, window_seconds, prompt_tokens, completion_tokens, estimated_tokens, requests"
                    " FROM usage_windows WHERE window_start + window_seconds > ?",
                    (now,),
                )
            ]
