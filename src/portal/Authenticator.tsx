import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { post } from "../api";
import { CopyValue } from "../CopyValue";

type Setup = { secret: string; uri: string };

export function Authenticator({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: () => Promise<void>;
}) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [removing, setRemoving] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function clear() {
    setPassword("");
    setCode("");
    setSetup(null);
    setRemoving(false);
    setError("");
  }

  async function change(action: "setup" | "enable" | "disable") {
    setBusy(true);
    setError("");
    try {
      const path = "/api/v1/portal/authenticator/" + action;
      if (action === "setup") {
        setSetup(await post<Setup>(path));
        return;
      }
      const result = await post<{ recovery?: string }>(path, {
        current: password,
        code: code.trim(),
      });
      clear();
      setRecovery(result.recovery || "");
      await onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="permission-group factor">
      <h2>Two-step verification · {enabled ? "On" : "Off"}</h2>
      {recovery ? (
        <div className="key-result" role="status">
          <strong>Save your recovery code</strong>
          <p>
            Store this once-only code somewhere safe, separate from your phone.
            Use it with your password if you lose your authenticator. It removes
            that authenticator and signs out other browsers.
          </p>
          <CopyValue value={recovery} label="Copy recovery code" />
          <button
            className="primary"
            type="button"
            onClick={() => setRecovery("")}
          >
            I saved my recovery code
          </button>
        </div>
      ) : setup || removing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void change(removing ? "disable" : "enable");
          }}
        >
          {setup && (
            <>
              <p>
                Scan with your authenticator app, then enter your password and
                the six-digit code. Setup expires in 10 minutes.
              </p>
              <QRCodeSVG
                value={setup.uri}
                size={192}
                marginSize={4}
                title="Authenticator setup QR code"
              />
              <details>
                <summary>Enter a setup key instead</summary>
                <CopyValue value={setup.secret} label="Copy setup key" />
              </details>
            </>
          )}
          <p>Other browsers will be signed out. Your API keys keep working.</p>
          <label className="field">
            <span>Account password</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>Authenticator code</span>
            <input
              value={code}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              required
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button className="primary" disabled={busy}>
            {removing ? "Confirm removal" : "Verify and enable"}
          </button>
          <button
            type="button"
            className="subtle"
            disabled={busy}
            onClick={clear}
          >
            Cancel
          </button>
        </form>
      ) : enabled ? (
        <>
          <p>
            Sign-in requires your password and an authenticator code. Wait for a
            fresh code after each use.
          </p>
          <button type="button" onClick={() => setRemoving(true)}>
            Remove authenticator
          </button>
        </>
      ) : (
        <>
          <p>
            Add a six-digit code from your authenticator app when signing in.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void change("setup")}
          >
            Set up authenticator
          </button>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
