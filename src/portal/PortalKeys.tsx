import { CopyValue } from "../CopyValue";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { api, post } from "../api";
import { dateLabel } from "./format";
import type { PortalKey, PortalMe } from "./types";

export function PortalKeys({
  me,
  onChange,
  onKeyOpen,
  onError,
}: {
  me: PortalMe;
  onKeyOpen: (open: boolean) => void;
  onChange: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{
    key: string;
    name: string;
    id: string;
  } | null>(null);
  const [confirming, setConfirming] = useState<PortalKey | null>(null);
  const route = me.level?.routes.find((entry) => entry.ready);
  useEffect(() => {
    if (!issued && (!busy || confirming)) return;
    onKeyOpen(true);
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      onKeyOpen(false);
    };
  }, [issued, busy, confirming, onKeyOpen]);

  const snippet = issued
    ? `OPENAI_BASE_URL=${me.base_url}\nOPENAI_API_KEY=${issued.key}`
    : "";

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      onError("");
      await onChange();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="portal-page">
      <div className="section-heading">
        <div>
          <h1>API keys</h1>
          <p>
            Create a separate key for each app to track its usage. All keys
            share your account’s access and limits.
          </p>
        </div>
      </div>
      {!issued && (
        <form
          className="portal-inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const result = await post<{
                key: string;
                record: PortalKey;
              }>("/api/v1/portal/keys", { name: name.trim() });
              setIssued({
                key: result.key,
                name: result.record.name,
                id: result.record.id,
              });
              setName("");
            });
          }}
        >
          <label className="field">
            <span>Key name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="laptop, ci-runner, notebook…"
              maxLength={60}
              required
            />
          </label>
          <button className="primary" disabled={busy || !name.trim()}>
            <Plus size={16} />
            Create key
          </button>
        </form>
      )}
      {issued && (
        <div className="key-result" role="status">
          <p>
            Copy the key for <strong>{issued.name}</strong> now. It is shown
            once.
          </p>
          <CopyValue key={issued.key} value={issued.key} label="Copy key" />
          <p>Base URL</p>
          <CopyValue value={me.base_url} label="Copy base URL" />
          {route ? (
            <>
              <p>Model name for your app</p>
              <CopyValue value={route.name} label="Copy model name" />
            </>
          ) : (
            <p>
              No route is ready. Check Overview or ask your administrator for a
              model name.
            </p>
          )}
          <details>
            <summary>Environment variables for developers</summary>
            <pre className="portal-snippet">{snippet}</pre>
          </details>
          <button
            type="button"
            className="primary"
            onClick={() => setIssued(null)}
          >
            I saved the key
          </button>
        </div>
      )}
      {me.keys.length > 0 && (
        <p className="hint">
          Revoking a key stops new requests from apps using it. The short ID
          helps identify each key in Usage.
        </p>
      )}
      <ul className="portal-list" aria-label="Your API keys">
        {me.keys.map((key) => (
          <li key={key.id}>
            <div>
              <strong>{key.name}</strong>
              <small>Key ID · {key.id.slice(-8)}</small>
              <small>
                Created {dateLabel(key.created)} · Last used{" "}
                {dateLabel(key.last_used)}
              </small>
            </div>
            {confirming?.id === key.id ? (
              <span className="portal-confirm">
                Revoke {key.name}?
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/v1/portal/keys/${key.id}`, {
                        method: "DELETE",
                      });
                      setConfirming(null);
                      if (issued?.id === key.id) setIssued(null);
                    })
                  }
                >
                  Revoke
                </button>
                <button
                  type="button"
                  className="subtle"
                  onClick={() => setConfirming(null)}
                >
                  Keep
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="danger text-button"
                onClick={() => setConfirming(key)}
              >
                Revoke
              </button>
            )}
          </li>
        ))}
      </ul>
      {!me.keys.length && !issued && (
        <p className="hint">
          No keys yet. Create one to start sending requests.
        </p>
      )}
    </section>
  );
}
