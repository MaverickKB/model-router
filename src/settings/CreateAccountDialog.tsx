import { defaultLevel, levelLabel } from "./levelOptions";
import { useDraftGuard } from "../draftGuard";
import { useState } from "react";
import { post } from "../api";
import { Dialog, Field, Select } from "../components";
import type { AccountSummary, ActivationLink, Config } from "../types";
import { ActivationDialog } from "./ActivationDialog";

// Creating an account issues its activation link in the same response; the
// success view hands that link over exactly once.
export function CreateAccountDialog({
  automatic,
  config,
  onCreated,
  onClose,
}: {
  automatic: boolean;
  config: Config;
  onCreated: () => Promise<void> | void;
  onClose: () => void;
}) {
  const levels = config.account_levels.filter((level) => !level.closed_to_new);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [name, setName] = useState("");
  const [initialLevel] = useState(() => defaultLevel(levels));
  const [levelId, setLevelId] = useState(initialLevel);
  const selectedLevel = levels.find((level) => level.id === levelId);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    account: AccountSummary;
    activation: ActivationLink;
  } | null>(null);
  const changed =
    !result && (!!username || !!email || !!name || levelId !== initialLevel);
  useDraftGuard(changed);
  function close() {
    if (busy) return;
    if (!changed || window.confirm("Discard the new account draft?")) onClose();
  }
  if (result)
    return (
      <ActivationDialog
        link={result.activation}
        purpose="activate"
        accountName={result.account.name}
        accountsEnabled={config.accounts.enabled}
        onClose={onClose}
      />
    );
  return (
    <Dialog title="Invite user" onClose={close}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!selectedLevel) return;
          setBusy(true);
          setError("");
          try {
            const value = await post<{
              account: AccountSummary;
              activation: ActivationLink;
            }>("/api/v1/accounts", {
              username: username.trim().toLowerCase(),
              name: name.trim() || null,
              ...(email.trim() && {
                email: email.trim(),
                send_email: automatic && sendEmail,
              }),
              level_id: levelId,
            });
            await onCreated();
            setResult(value);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="hint">
          The person chooses a password and creates their own API keys. You can
          copy, share or show the invitation as a QR code.
        </p>
        <Field
          label="Username"
          hint="2–64 lowercase letters, digits, dots, dashes or underscores."
        >
          <input
            required
            autoFocus
            autoComplete="off"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label="Display name (optional)">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label="Email (optional)"
          hint={
            automatic
              ? "Leave blank for manual delivery."
              : "Enable email delivery in Accounts to send automatically."
          }
        >
          <input
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        {automatic && email.trim() && (
          <label className="mail-choice">
            <input
              type="checkbox"
              checked={sendEmail}
              onChange={(e) => setSendEmail(e.target.checked)}
            />
            Email this invitation to {email.trim()}
          </label>
        )}
        <Field label="Level">
          <Select
            label="Level"
            value={selectedLevel?.id ?? ""}
            onChange={setLevelId}
          >
            {!selectedLevel && <option value="">Choose a level</option>}
            {levels.map((level) => (
              <option key={level.id} value={level.id}>
                {levelLabel(level)}
              </option>
            ))}
          </Select>
        </Field>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button className="primary" disabled={busy || !selectedLevel}>
            {busy ? "Creating…" : "Create invitation"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
