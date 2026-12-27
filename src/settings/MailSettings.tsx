import { Mail, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { api, post, put } from "../api";
import { Field, Select, Switch } from "../components";
import { useDraftGuard } from "../draftGuard";

export interface Settings {
  enabled: boolean;
  host: string;
  port: number;
  security: string;
  username: string;
  sender: string;
  link_origin: string;
  password_saved: boolean;
}

export function MailSettings({
  onChange,
}: {
  onChange: (settings: Settings) => void;
}) {
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState<Settings>();
  const [password, setPassword] = useState("");
  const [recipient, setRecipient] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const changed = draft !== saved || !!password;
  useDraftGuard(changed);

  useEffect(() => {
    const controller = new AbortController();
    api<Settings>("/api/v1/smtp", { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted) return;
        setSaved(value);
        setDraft(value);
        onChange(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [onChange]);

  if (!saved || !draft)
    return error ? (
      <p role="alert">Could not load email settings. {error}</p>
    ) : null;
  const sameLogin =
    saved.host === draft.host &&
    saved.port === draft.port &&
    saved.security === draft.security &&
    saved.username === draft.username;
  function edit(fields: Partial<Settings>) {
    if (draft) setDraft({ ...draft, ...fields });
    setError("");
    setNotice("");
  }
  return (
    <details className="mail-settings">
      <summary>
        <Mail size={17} /> Email delivery (SMTP){" "}
        <span>{saved.enabled ? "Automatic" : "Manual only"}</span>
      </summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          setNotice("");
          try {
            const { password_saved, ...values } = draft;
            const next = await put<Settings>("/api/v1/smtp", {
              ...values,
              password: password || null,
            });
            setSaved(next);
            setDraft(next);
            setPassword("");
            onChange(next);
            setNotice("Email settings saved.");
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="setting-row">
          <div>
            <strong>Email invitations and password resets</strong>
            <p>
              Send automatically when a user has an email address. You can
              always copy, share or show a QR code.
            </p>
          </div>
          <Switch
            label="Email invitations and password resets"
            checked={draft.enabled}
            onChange={() => edit({ enabled: !draft.enabled })}
            disabled={busy}
          />
        </div>
        <Field
          label="Router address for links"
          hint="Use an address recipients can open. Omit /portal. Automatic email requires HTTPS. Leave blank for manual links using the current router address."
        >
          <input
            type="url"
            placeholder="https://router.example.org"
            required={draft.enabled}
            value={draft.link_origin}
            onChange={(e) => edit({ link_origin: e.target.value.trim() })}
          />
        </Field>
        <div className="field-pair">
          <Field label="SMTP server">
            <input
              value={draft.host}
              required={draft.enabled}
              placeholder="smtp.example.org"
              onChange={(e) => edit({ host: e.target.value.trim() })}
            />
          </Field>
          <Field label="Sender email">
            <input
              type="email"
              value={draft.sender}
              required={draft.enabled}
              placeholder="router@example.org"
              onChange={(e) => edit({ sender: e.target.value.trim() })}
            />
          </Field>
          <Field label="Encryption">
            <Select
              label="Encryption"
              value={draft.security}
              onChange={(security) =>
                edit({ security, port: security === "tls" ? 465 : 587 })
              }
            >
              <option value="starttls">STARTTLS (usually 587)</option>
              <option value="tls">TLS from connection (usually 465)</option>
            </Select>
          </Field>
          <Field label="SMTP port">
            <input
              type="number"
              value={draft.port || ""}
              min={1}
              max={65535}
              required
              onChange={(e) => edit({ port: Number(e.target.value) })}
            />
          </Field>
          <Field
            label="SMTP username"
            hint="Leave both login fields empty for a relay without sign-in."
          >
            <input
              value={draft.username}
              autoComplete="off"
              onChange={(e) => edit({ username: e.target.value })}
            />
          </Field>
          <Field
            label="SMTP password"
            hint={
              sameLogin && saved.password_saved
                ? "Saved. Leave blank to keep it. Clear the username to remove it."
                : "Use an app password if your provider requires one."
            }
          >
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required={
                !!draft.username && !(sameLogin && saved.password_saved)
              }
            />
          </Field>
        </div>
        {!window.isSecureContext && (
          <p className="hint">
            This page uses HTTP. Open the console over HTTPS or a private tunnel
            before entering mail credentials.
          </p>
        )}
        <footer>
          <button
            type="button"
            disabled={!changed || busy}
            onClick={() => {
              setDraft(saved);
              setPassword("");
              setNotice("");
              setError("");
            }}
          >
            Discard changes
          </button>
          <button className="primary" disabled={!changed || busy}>
            Save email settings
          </button>
        </footer>
      </form>
      {saved.host && saved.sender && (
        <form
          className="mail-test"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            setNotice("");
            try {
              await post("/api/v1/smtp/test", { recipient });
              setNotice(
                "Mail server accepted the test message. Check the recipient’s inbox and spam folder.",
              );
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field
            label="Test recipient"
            hint="Sends a test without an account link using saved settings."
          >
            <input
              type="email"
              value={recipient}
              required
              onChange={(e) => setRecipient(e.target.value)}
            />
          </Field>
          <button disabled={busy || changed || !recipient}>
            <Send size={15} />
            Send test email
          </button>
        </form>
      )}
      {notice && (
        <p className="saved" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
