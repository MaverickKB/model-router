import { Download, KeyRound, MonitorDown } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { CopyValue } from "../CopyValue";
import { chatRoutes } from "./PortalChat";
import type { PortalMe } from "./types";

interface Package {
  label: string;
  url: string;
  size: number;
}

export function PortalDownloads({
  me,
  onKeys,
}: {
  me: PortalMe;
  onKeys: () => void;
}) {
  const [packages, setPackages] = useState<Package[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const routes = chatRoutes(me);
  const [selected, setSelected] = useState("");
  const route = selected || routes[0]?.name || "";
  const ready = routes.some((entry) => entry.name === route);
  useEffect(() => {
    const controller = new AbortController();
    api<{ files: Package[] }>("/api/v1/portal/downloads", {
      signal: controller.signal,
    })
      .then((data) => setPackages(data.files))
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, []);

  async function downloadConfig() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/v1/portal/hermes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_id: me.account.id, route }),
      });
      if (!res.ok)
        throw new Error(
          (await res.json()).detail || "Unable to download your configuration.",
        );
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "config.yaml";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to download your configuration.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portal-page portal-downloads">
      <div className="section-heading">
        <div>
          <h1>Downloads</h1>
          <p>
            Connect a new device to {me.account.name || me.account.username}’s
            account.
          </p>
        </div>
      </div>
      <div className="permission-group">
        <h2>Connection details</h2>
        <CopyValue value={me.base_url} label="Copy base URL" />
        {me.base_url.startsWith("http:") && (
          <p className="transport-note">
            This address uses HTTP. Use a trusted private connection or ask for
            an HTTPS address before sending a key.
          </p>
        )}
        <label className="field">
          <span>Route for chat and Hermes</span>
          <select
            value={route}
            disabled={!routes.length}
            onChange={(e) => setSelected(e.target.value)}
          >
            {!ready && <option value={route}>No route selected</option>}
            {routes.map((entry) => (
              <option value={entry.name} key={entry.name}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        {!routes.length && (
          <p className="hint">
            Your account needs an available chat route to set up Hermes.
          </p>
        )}
        <p className="hint">
          Create a separate API key for this device. Save it when it appears.
          Downloads never contain your key.
        </p>
        <button onClick={onKeys}>
          <KeyRound size={16} />
          Manage API keys
        </button>
      </div>
      {packages && packages.length > 0 && (
        <div className="permission-group">
          <h2>Desktop app</h2>
          <p className="hint">
            Extract the full archive. Open Router Desktop, enter your HTTPS
            base URL and personal key, then choose a route. For private HTTP,
            use the server’s private IP address and review the warning first.
          </p>
          <p className="hint">
            Preview builds. The Mac app is signed locally and Windows has no
            publisher signature. Your operating system may block installation.
            Conversations and optional memory stay in your local profile.
            Enabling recall sends selected notes with your requests.
          </p>
          <div className="download-links">
            {packages.map((file) => (
              <a href={file.url} key={file.url} download>
                <MonitorDown size={18} />
                {file.label} · {(file.size / 1048576).toFixed(1)} MB
              </a>
            ))}
          </div>
        </div>
      )}
      <div className="permission-group">
        <h2>Hermes setup</h2>
        <ol>
          <li>
            Save the file as <code>~/.hermes/config.yaml</code> in a fresh
            installation. If you already have a configuration, merge only the
            model section.
          </li>
          <li>
            In <code>~/.hermes/.env</code>, add{" "}
            <code>MODEL_ROUTER_API_KEY=your-key</code> and replace{" "}
            <code>your-key</code> with this device’s key.
          </li>
          <li>
            Restart Hermes and send a test message. Check Usage to confirm the
            request.
          </li>
        </ol>
        <button
          className="primary"
          disabled={busy || !ready}
          onClick={downloadConfig}
        >
          <Download size={16} />
          Download config.yaml
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
