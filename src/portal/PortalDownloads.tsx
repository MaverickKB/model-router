import { HelpLink } from "../HelpLink";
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
  const [desktopUrl, setDesktopUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const routes = chatRoutes(me);
  const [selected, setSelected] = useState("");
  const route = selected || routes[0]?.name || "";
  const ready = routes.some((entry) => entry.name === route);
  useEffect(() => {
    const controller = new AbortController();
    api<{ files: Package[]; desktop_base_url?: string }>(
      "/api/v1/portal/downloads",
      {
        signal: controller.signal,
      },
    )
      .then((data) => {
        setPackages(data.files);
        setDesktopUrl(data.desktop_base_url || "");
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, []);

  const [status, setStatus] = useState("");
  async function download(file?: Package) {
    setStatus("");
    setBusy(true);
    setError("");
    try {
      const res = await fetch(file?.url ?? "/api/v1/portal/hermes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_id: me.account.id, route }),
      });
      if (!res.ok)
        throw new Error(
          (await res.json()).detail ||
            "Download failed. Check your connection and try again.",
        );
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = file ? file.url.split("/").pop()! : "config.yaml";
      link.click();
      if (file)
        setStatus(
          "Download started. Stay signed in until the desktop app connects.",
        );
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Download failed. Check your connection and try again.",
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
          <span>Route for desktop and Hermes</span>
          <select
            value={route}
            disabled={busy || !routes.length}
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
            Your account needs an available chat route to set up a new device.
          </p>
        )}
        <p className="hint">
          Desktop setup creates a separate key. You can revoke it here if you
          lose the device.
        </p>
        <button onClick={onKeys}>
          <KeyRound size={16} />
          Manage API keys
        </button>
      </div>
      {packages && packages.length > 0 && (
        <div className="permission-group">
          <h2>Desktop app</h2>
          <div className="download-links">
            {packages.some((file) => file.label.startsWith("macOS")) && (
              <HelpLink guide="mac">Mac installation guide</HelpLink>
            )}
            {packages.some((file) => file.label.startsWith("Windows")) && (
              <HelpLink guide="windows">Windows installation guide</HelpLink>
            )}
          </div>
          <p className="hint">
            Keep your download private. Its one-time setup code expires in 30
            minutes, when you sign out, or when you download another copy for
            the same platform.
          </p>
          <p>
            Extract the whole archive. On Windows, run the included installer or
            open the app. On Mac, keep both files together and open the app. If
            prompted, choose <code>router-setup.json</code> from the same
            folder. Check the server address and select <strong>Connect</strong>
            .
          </p>
          <p className="hint">
            Preview builds. The Mac app is signed locally and Windows has no
            publisher signature. Your operating system may block installation.
            Conversations and optional memory stay in your local profile.
            Enabling recall sends selected notes with your requests.
          </p>
          {desktopUrl && (
            <>
              <p>
                Replacing a key? Use this desktop address to reopen the same
                workspace.
              </p>
              <CopyValue value={desktopUrl} label="Copy desktop address" />
            </>
          )}
          <div className="download-links">
            {packages.map((file) => (
              <button
                key={file.url}
                disabled={busy || !ready}
                onClick={() => download(file)}
              >
                <MonitorDown size={18} />
                {file.label} · {(file.size / 1048576).toFixed(1)} MB
              </button>
            ))}
          </div>
          {busy && <p role="status">Preparing your download…</p>}
          {status && <p role="status">{status}</p>}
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
            Create a key in <strong>Manage API keys</strong>. In{" "}
            <code>~/.hermes/.env</code>, add{" "}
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
          onClick={() => download()}
        >
          <Download size={16} />
          Download config.yaml
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
