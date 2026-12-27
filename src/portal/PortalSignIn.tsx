import { HelpLink } from "../HelpLink";
import { KeyRound, Network } from "lucide-react";
import { useState } from "react";
import { ApiError, post } from "../api";
import { Field } from "../components";

export function hashToken() {
  const match = /(?:^#|[#&])token=([^&]+)/.exec(location.hash);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
}

export function PortalSignIn({
  token,
  error,
  onSignedIn,
}: {
  token: string;
  error: string;
  onSignedIn: (recovered: boolean) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);
  const [message, setMessage] = useState(error);
  const [busy, setBusy] = useState(false);
  const activating = token !== "";
  const [challenge, setChallenge] = useState(false);
  const [code, setCode] = useState("");
  const [recover, setRecover] = useState(false);

  let action = busy ? "Signing in…" : "Sign in";
  if (activating) {
    action = "Activate account";
    if (token.startsWith("mrr_")) action = "Reset password";
    if (token.startsWith("mrf_")) action = "Recover account";
    if (busy) action = "Saving…";
  }
  if (challenge) action = busy ? "Verifying…" : "Verify code";

  async function submit() {
    setBusy(true);
    try {
      const body = activating
        ? { token, password }
        : { username, password, remember };
      const path = activating
        ? "/api/v1/portal/activate"
        : "/api/v1/portal/login";
      const result = await post<{ recovered?: boolean }>(
        path,
        challenge ? { ...body, code: code.trim() } : body,
      );
      if (activating) history.replaceState(null, "", "/portal");
      setMessage("");
      setPassword("");
      setConfirm("");
      await onSignedIn(!!result.recovered);
    } catch (e) {
      if (e instanceof ApiError && e.status === 428) {
        setChallenge(true);
        setMessage("");
        return;
      }
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="unlock">
      <Network size={34} />
      <h1>Model Router · Portal</h1>
      <HelpLink guide="portal" />
      <p>
        {challenge
          ? "Complete two-step verification"
          : activating
            ? "Choose a password for your account."
            : "Sign in to manage API keys and check usage."}
      </p>
      {!window.isSecureContext && (
        <p className="transport-note">
          This connection uses HTTP. Use HTTPS outside a trusted private
          network.
        </p>
      )}
      <form
        className="paper"
        onSubmit={(event) => {
          event.preventDefault();
          if (activating && password !== confirm) {
            setMessage("Passwords do not match");
            return;
          }
          void submit();
        }}
      >
        {challenge ? (
          <>
            <label className="field">
              <span>{recover ? "Recovery code" : "Authenticator code"}</span>
              <input
                key={String(recover)}
                autoFocus
                autoComplete="one-time-code"
                inputMode={recover ? "text" : "numeric"}
                value={code}
                required
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <p>
              {recover
                ? "Using your recovery code removes the lost authenticator and signs out other browsers."
                : "Enter a fresh six-digit code from your app."}
            </p>
            <button
              className="subtle"
              type="button"
              onClick={() => {
                setCode("");
                setMessage("");
                setRecover(!recover);
              }}
            >
              {recover ? "Use authenticator" : "Use recovery code"}
            </button>
            <button
              className="subtle"
              type="button"
              onClick={() => {
                setCode("");
                setMessage("");
                setChallenge(false);
                setRecover(false);
              }}
            >
              Back
            </button>
          </>
        ) : activating ? (
          <>
            <Field
              label="New password"
              hint="12 to 256 characters. Anything except your username."
            >
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                autoComplete="new-password"
                minLength={12}
                maxLength={256}
                required
              />
            </Field>
            <label className="field">
              <span>Confirm password</span>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                required
              />
            </label>
          </>
        ) : (
          <>
            <label className="field">
              <span>Username</span>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
                autoComplete="username"
                autoCapitalize="none"
                required
              />
            </label>
            <label className="field">
              <span>Password</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </label>
            <label className="portal-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={() => setRemember(!remember)}
              />
              Stay signed in on this browser
            </label>
          </>
        )}
        {message && (
          <p className="error" role="alert">
            {message}
          </p>
        )}
        <button className="primary" disabled={busy}>
          <KeyRound size={16} />
          {action}
        </button>
        <small>
          {activating
            ? "This link works once. A refused password leaves it usable."
            : "Invitation only. Ask your administrator for an invitation, a password reset or help with a lost authenticator."}
        </small>
      </form>
    </div>
  );
}
