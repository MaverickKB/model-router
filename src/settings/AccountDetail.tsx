import { levelLabel } from "./levelOptions";
import { windowLabel } from "../budget";
import { useDraftGuard } from "../draftGuard";
import { KeyRound, Link2, MonitorSmartphone, Save, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, post } from "../api";
import { Dialog, Field, Select, Switch, when } from "../components";
import type {
  AccountDetail as Detail,
  AccountSummary,
  ActivationLink,
  Config,
} from "../types";
import { ActivationDialog } from "./ActivationDialog";
import { concurrencyLabel, UsageMeter } from "./UsageMeter";
import { AccountUsagePanel } from "../views/UsageView";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// One account's management surface. Every action is a request to the accounts
// API followed by a reload; nothing here touches the configuration revision.
export function AccountDetail({
  automatic,
  account: initial,
  config,
  onChanged,
  onClose,
}: {
  automatic: boolean;
  account: AccountSummary;
  config: Config;
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const base = `/api/v1/accounts/${initial.id}`;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [email, setEmail] = useState(initial.email || "");
  const [sendEmail, setSendEmail] = useState(true);
  const [name, setName] = useState(initial.name);
  const [levelId, setLevelId] = useState(initial.level_id);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [operatorKey, setOperatorKey] = useState("");
  const [link, setLink] = useState<ActivationLink | null>(null);
  const [confirming, setConfirming] = useState(false);
  const account = detail?.account ?? initial;
  const availableLevels = config.account_levels.filter(
    (level) => !level.closed_to_new || level.id === account.level_id,
  );
  const emailChanged = email.trim() !== (account.email || "");
  const changed =
    emailChanged || name !== account.name || levelId !== account.level_id;
  useDraftGuard(changed);
  function close() {
    if (busy) return;
    if (!changed || window.confirm("Discard changes to this account?"))
      onClose();
  }
  const pending = account.status === "pending";
  const suspended = account.status === "suspended";
  const load = useCallback(async () => {
    try {
      setDetail(await api<Detail>(base));
    } catch (e) {
      setError(message(e));
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
      await onChanged();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const put = (body: unknown) =>
    api(base, { method: "PUT", body: JSON.stringify(body) });
  async function remove() {
    setBusy(true);
    try {
      await api(base, { method: "DELETE" });
      await onChanged();
      onClose();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  const windows = detail?.usage_windows ?? [];
  return (
    <Dialog title={account.name} onClose={close} wide>
      <div className="dialog-body account-detail">
        <p>
          {account.username} · {account.status} · Created{" "}
          {when(account.created)} · Last sign-in {when(account.last_login)}
        </p>
        <section className="permission-group">
          <h3>
            <Link2 size={16} />
            {pending ? "Activation link" : "Password reset"}
          </h3>
          <p className="hint">
            {pending
              ? account.activation_pending
                ? `A link is outstanding until ${when(account.activation_expires)}. Issuing another replaces it.`
                : "No usable link is outstanding. Issue one and hand it to the person."
              : "Issuing a reset link signs this user out. They choose their own password. API keys and two-step verification stay in place."}
          </p>
          {emailChanged ? (
            <p className="hint">
              Save the changed email address before issuing a link.
            </p>
          ) : (
            automatic &&
            account.email && (
              <label className="mail-choice">
                <input
                  type="checkbox"
                  checked={sendEmail}
                  onChange={(e) => setSendEmail(e.target.checked)}
                />
                Email this {pending ? "invitation" : "password reset"} to{" "}
                {account.email}
              </label>
            )
          )}
          <button
            type="button"
            disabled={busy || suspended || emailChanged}
            onClick={() => {
              if (
                account.activation_expires &&
                account.activation_expires > Date.now() / 1000 &&
                !window.confirm(
                  `Replace the outstanding link for ${account.name}? The previous link will stop working.`,
                )
              )
                return;
              setRecovering(false);
              setOperatorKey("");
              void run(async () =>
                setLink(
                  await post<ActivationLink>(`${base}/activation`, {
                    send_email: automatic && !!account.email && sendEmail,
                    expected_email: account.email || "",
                  }),
                ),
              );
            }}
          >
            {pending ? "Issue activation link" : "Issue password-reset link"}
          </button>
          {account.authenticator_enabled && !suspended && !pending && (
            <details
              className="factor"
              onToggle={(e) => {
                if (!e.currentTarget.open) setOperatorKey("");
              }}
            >
              <summary>Lost authenticator and recovery code</summary>
              <p>
                Verify the person’s identity first. This replaces any
                outstanding link and signs them out. Redeeming it resets their
                password and removes two-step verification. Existing API keys
                keep working.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const key = operatorKey;
                  setOperatorKey("");
                  void run(async () => {
                    const result = await post<ActivationLink>(
                      base + "/recover",
                      { operator_key: key },
                    );
                    setRecovering(true);
                    setLink(result);
                  });
                }}
              >
                <Field label="Confirm operator key">
                  <input
                    type="password"
                    autoComplete="off"
                    required
                    value={operatorKey}
                    onChange={(e) => setOperatorKey(e.target.value)}
                  />
                </Field>
                <button className="danger" disabled={busy}>
                  Issue 15-minute recovery link
                </button>
              </form>
            </details>
          )}
          {suspended && (
            <p className="hint">Enable the account before issuing a link.</p>
          )}
        </section>
        <form
          aria-label="Account details"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              put({
                name: name.trim(),
                level_id: levelId,
                ...(emailChanged && { email: email.trim() }),
              }),
            );
          }}
        >
          <div className="field-pair">
            <Field label="Name">
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Level">
              <Select label="Level" value={levelId} onChange={setLevelId}>
                {!availableLevels.some((l) => l.id === levelId) && (
                  <option value={levelId}>Level removed</option>
                )}
                {availableLevels.map((level) => (
                  <option key={level.id} value={level.id}>
                    {levelLabel(level)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field
            label="Email (optional)"
            hint="Changing this address invalidates outstanding invitation and reset links."
          >
            <input
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <footer>
            <button className="primary" disabled={busy}>
              <Save size={15} />
              Save account
            </button>
          </footer>
        </form>
        <div className="setting-row">
          <div>
            <strong>Account enabled</strong>
            <p>
              {pending
                ? "Activate the account with its link before enabling it."
                : suspended
                  ? "Suspended. Keys are refused and the portal refuses sign-in."
                  : "Suspending signs the person out of the portal and refuses their keys."}
            </p>
          </div>
          <Switch
            label="Account enabled"
            checked={account.status === "active"}
            disabled={pending || busy}
            onChange={() => {
              if (
                !suspended &&
                !window.confirm(
                  `Suspend ${account.name}? They will be signed out and their keys refused.`,
                )
              )
                return;
              void run(() =>
                put({ status: suspended ? "active" : "suspended" }),
              );
            }}
          />
        </div>
        <section className="permission-group">
          <h3>Usage</h3>
          <UsageMeter usage={account.usage} />
          {account.usage && (
            <p className="hint">{concurrencyLabel(account.usage)}</p>
          )}
          {detail?.usage && <AccountUsagePanel usage={detail.usage} />}
          {windows.length ? (
            <div className="account-rows" aria-label="Usage windows">
              {windows.map((row) => {
                const total =
                  row.prompt_tokens +
                  row.completion_tokens +
                  row.estimated_tokens;
                return (
                  <div
                    className="account-row"
                    key={`${row.window_start}-${row.window_seconds}`}
                  >
                    <span>
                      <strong>{when(row.window_start)}</strong>
                      <small>{windowLabel(row.window_seconds)} window</small>
                    </span>
                    <small>
                      {row.estimated_tokens ? "≈ " : ""}
                      {total.toLocaleString()} tokens · {row.requests}{" "}
                      {row.requests === 1 ? "request" : "requests"}
                    </small>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="hint">No usage recorded in the last 7 days.</p>
          )}
        </section>
        <section className="permission-group">
          <h3>
            <KeyRound size={16} />
            API keys
          </h3>
          {detail?.keys.length ? (
            <div className="account-rows" aria-label="Account keys">
              {detail.keys.map((key) => (
                <div className="account-row" key={key.id}>
                  <span>
                    <strong>{key.name}</strong>
                    <small>
                      Created {when(key.created)} · Last used{" "}
                      {when(key.last_used)}
                    </small>
                  </span>
                  <span className="actions">
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Revoke key ${key.name}`}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Revoke “${key.name}” for ${account.name}? Apps using this key will lose access immediately.`,
                          )
                        )
                          return;
                        void run(() =>
                          api(`${base}/keys/${key.id}`, { method: "DELETE" }),
                        );
                      }}
                    >
                      Revoke
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="hint">
              No keys. The person creates keys in the portal.
            </p>
          )}
        </section>
        <section className="permission-group">
          <h3>
            <MonitorSmartphone size={16} />
            Registered devices
          </h3>
          {detail?.devices.length ? (
            <div className="account-rows" aria-label="Account devices">
              {detail.devices.map((device) => (
                <div className="account-row" key={device.id}>
                  <span
                    className={`status-dot ${device.enabled ? "available" : "disabled"}`}
                  />
                  <span>
                    <strong>
                      {device.name} · {device.address}
                    </strong>
                    <small>
                      {device.enabled ? "Enabled" : "Disabled"} · Last matched{" "}
                      {when(device.last_matched)}
                      {device.shadows?.map(
                        (s) =>
                          ` · Takes precedence over ${s.client_name} (${s.network})`,
                      )}
                    </small>
                  </span>
                  {!!device.shadows?.length && (
                    <span className="badge badge-shadow">Overrides policy</span>
                  )}
                  <span className="actions">
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`${device.enabled ? "Disable" : "Enable"} device ${device.name}`}
                      onClick={() =>
                        void run(() =>
                          api(`/api/v1/devices/${device.id}`, {
                            method: "PUT",
                            body: JSON.stringify({ enabled: !device.enabled }),
                          }),
                        )
                      }
                    >
                      {device.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Remove device ${device.name}`}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Remove ${device.name} (${device.address}) from ${account.name}? This address will lose device access.`,
                          )
                        )
                          return;
                        void run(() =>
                          api(`/api/v1/devices/${device.id}`, {
                            method: "DELETE",
                          }),
                        );
                      }}
                    >
                      Remove
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="hint">
              {config.accounts.device_registration_enabled
                ? "No registered devices."
                : "Device pre-registration is off; nothing to show."}
            </p>
          )}
        </section>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          {confirming ? (
            <>
              <span className="hint">
                Remove {account.name} with its keys, sessions, devices and
                usage? This cannot be undone.
              </span>
              <button type="button" onClick={() => setConfirming(false)}>
                Keep
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => void remove()}
              >
                Remove permanently
              </button>
            </>
          ) : (
            <button
              type="button"
              className="danger text-button"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={15} />
              Remove account
            </button>
          )}
        </footer>
      </div>
      {link && (
        <ActivationDialog
          link={link}
          purpose={pending ? "activate" : recovering ? "recover" : "reset"}
          accountName={account.name}
          accountsEnabled={config.accounts.enabled}
          onClose={() => setLink(null)}
        />
      )}
    </Dialog>
  );
}
