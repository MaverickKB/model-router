import { CopyValue } from "../CopyValue";
import { AccessPreview, sharingDescription } from "./ChangePreview";
import { canLeave, useDraftGuard } from "../draftGuard";
import { Check, KeyRound, Save } from "lucide-react";
import { useState } from "react";
import { post } from "../api";
import { Field, ListInput, Select, Switch } from "../components";
import { requireUnchanged, sameRecord } from "../editor-state";
import type { Config } from "../types";
import { SavedAccess } from "./SettingsSummary";

type Props = {
  config: Config;
  operatorUrl: string | null;
  save: (config: Config) => Promise<Config>;
  onSignOut: () => void;
};

export function AccessSettings({
  config,
  operatorUrl,
  save,
  onSignOut,
}: Props) {
  const [draft, setDraft] = useState(config.security);
  const [baseline, setBaseline] = useState(config.security);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState("");
  const changed = !sameRecord(baseline, draft);
  useDraftGuard(changed || !!newKey);
  return (
    <section aria-labelledby="access-heading" className="access-settings">
      <SavedAccess config={config} operatorUrl={operatorUrl} />
      {changed && (
        <p className="hint" role="status">
          Changes below are not active until saved.
        </p>
      )}
      <form
        className="settings-form"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            requireUnchanged(baseline, config.security, "access settings");
            if (
              !draft.operator_auth_enabled &&
              (baseline.operator_auth_enabled ||
                !sameRecord(
                  baseline.operator_networks,
                  draft.operator_networks,
                )) &&
              draft.operator_networks.length &&
              !window.confirm(
                `Allow management without an operator key from ${draft.operator_networks.join(", ")}? This includes changing credentials and permissions.`,
              )
            )
              return;
            if (
              draft.anonymous_client_id !== baseline.anonymous_client_id &&
              !window.confirm(
                sharingDescription(config, draft.anonymous_client_id) +
                  " Change shared access?",
              )
            )
              return;
            const security = { ...draft };
            const result = await save({
              ...config,
              security,
            });
            setDraft(result.security);
            setBaseline(result.security);
            setSaved(true);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="setting-row">
          <div>
            <strong>Operator sign-in</strong>
            <p>
              {draft.operator_auth_enabled
                ? "This browser stays signed in across restarts. If a key is created on first save, find operator-bootstrap.key in the router’s state directory before signing out."
                : "Trusted addresses can manage the router without signing in."}
            </p>
          </div>
          <Switch
            label="Operator sign-in"
            checked={draft.operator_auth_enabled}
            onChange={() =>
              setDraft({
                ...draft,
                operator_auth_enabled: !draft.operator_auth_enabled,
              })
            }
          />
        </div>
        {!draft.operator_auth_enabled && (
          <Field
            label="Trusted operator networks"
            hint="Only these source addresses can open Settings without a key. Loopback includes your SSH tunnel."
          >
            <ListInput
              values={draft.operator_networks}
              onValues={(operator_networks) =>
                setDraft({ ...draft, operator_networks })
              }
            />
          </Field>
        )}
        <Field
          label="Default unkeyed policy (optional)"
          hint="For a single app, issue its own key in Callers. A shared default can grant access to every matching app without a key."
        >
          <Select
            value={draft.anonymous_client_id || ""}
            onChange={(anonymous_client_id) =>
              setDraft({
                ...draft,
                anonymous_client_id: anonymous_client_id || null,
              })
            }
          >
            <option value="">No default policy</option>
            {config.clients
              .filter((c) => c.enabled && c.kind !== "service")
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
        </Field>
        <details className="advanced">
          <summary>Sessions</summary>
          <Field label="Keep this browser signed in (hours)">
            <input
              type="number"
              min="1"
              max="720"
              value={draft.session_hours}
              onChange={(e) =>
                setDraft({ ...draft, session_hours: Number(e.target.value) })
              }
            />
          </Field>
        </details>
        {changed && (
          <AccessPreview config={config} saved={baseline} draft={draft} />
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          {saved && !changed && (
            <span className="saved" role="status">
              <Check size={15} />
              Access settings saved
            </span>
          )}
          <button className="primary" disabled={busy}>
            <Save size={15} />
            {busy ? "Saving…" : "Save access settings"}
          </button>
        </footer>
      </form>
      <details className="advanced">
        <summary>Operator key</summary>
        <p className="hint">
          Replace the key used to sign into Settings. Agent keys are
          independent. Other operator sessions will need to sign in again; this
          browser stays connected.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            if (
              !window.confirm(
                "Replace the operator key? The old key will stop working and other operator sessions will be signed out.",
              )
            )
              return;
            setBusy(true);
            try {
              const result = await post<{ key: string }>(
                "/api/v1/operator/key",
                {},
              );
              setNewKey(result.key);
              setError("");
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <KeyRound size={15} />
          Generate replacement operator key
        </button>
        {newKey && (
          <div className="key-result">
            <p>New operator key. Save it now. It is displayed only here.</p>
            <CopyValue key={newKey} value={newKey} label="Copy operator key" />
            <button type="button" onClick={() => setNewKey("")}>
              I saved the key
            </button>
          </div>
        )}
      </details>
      {config.security.operator_auth_enabled && (
        <button
          className="text-button"
          type="button"
          onClick={() => {
            if (canLeave()) onSignOut();
          }}
        >
          Sign out of this browser
        </button>
      )}
    </section>
  );
}
