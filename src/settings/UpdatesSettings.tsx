import { HotReload } from "./HotReload";
import { useEffect, useState } from "react";
import { api, post } from "../api";
import { Switch } from "../components";
import type { Config, ReleaseStatus } from "../types";

export function UpdatesSettings({
  config,
  save,
}: {
  config: Config;
  save: (config: Config) => Promise<Config>;
}) {
  const [draft, setDraft] = useState(config.updates);
  const [status, setStatus] = useState<ReleaseStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  async function load(refresh = false) {
    setError("");
    try {
      setStatus(
        await api<ReleaseStatus>(
          "/api/v1/updates" + (refresh ? "?refresh=true" : ""),
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  useEffect(() => {
    void load();
  }, []);
  return (
    <section aria-labelledby="updates-heading" className="access-settings">
      <h2 id="updates-heading">Updates</h2>
      <HotReload busy={busy !== ""} />
      <p className="hint">
        Installing a release downloads code from GitHub. Servers with hot reload
        wait for active requests. Other servers restart immediately.
      </p>
      <div className="setting-row">
        <div>
          <strong>Check GitHub for releases</strong>
          <p>
            Repository {status?.repository || draft.repository}. This switch
            saves immediately. Turn it off to stop release checks.
          </p>
        </div>
        <Switch
          label="Check GitHub for releases"
          disabled={busy !== ""}
          checked={draft.check_enabled}
          onChange={async () => {
            const updates = {
              ...draft,
              check_enabled: !draft.check_enabled,
            };
            setBusy("save");
            try {
              const saved = await save({ ...config, updates });
              setDraft(saved.updates);
              await load(true);
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy("");
            }
          }}
        />
      </div>
      {status && (
        <p>
          Running {status.current}
          {status.latest ? `. Latest published ${status.latest}.` : "."}{" "}
          {status.error}
        </p>
      )}
      {status?.notes && (
        <details className="advanced">
          <summary>Release notes</summary>
          <pre className="update-notes">{status.notes}</pre>
        </details>
      )}
      {status?.html_url && (
        <p>
          <a href={status.html_url} target="_blank" rel="noreferrer">
            Release notes on GitHub
          </a>
        </p>
      )}
      <div className="setting-row">
        <button
          type="button"
          disabled={busy !== "" || !draft.check_enabled}
          onClick={async () => {
            setBusy("checking");
            await load(true);
            setBusy("");
          }}
        >
          Check now
        </button>
        <button
          type="button"
          className="primary"
          disabled={!status?.available || busy !== ""}
          onClick={async () => {
            if (!status?.latest) return;
            if (
              !window.confirm(
                `Install ${status.latest} from ${status.repository}? Without hot reload, the router restarts immediately and may interrupt active requests.`,
              )
            )
              return;
            setBusy("apply");
            setError("");
            try {
              await post("/api/v1/updates/apply", { tag: status.latest });
              setBusy("installed");
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
              setBusy("");
            }
          }}
        >
          {busy === "apply" ? "Updating…" : "Install update"}
        </button>
      </div>
      {busy === "installed" && (
        <p role="status">
          Update installed. Refresh this page after the router reloads to verify
          the running version.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
