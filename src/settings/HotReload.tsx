import { useEffect, useState } from "react";
import { api, post } from "../api";

interface ReloadStatus {
  enabled: boolean;
  generation: string;
  pending: boolean;
}

const path = "/api/v1/reload";

export function HotReload({ busy }: { busy: boolean }) {
  const [status, setStatus] = useState<ReloadStatus>();
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function check() {
      try {
        const next = await api<ReloadStatus>(path);
        if (stopped) return;
        setStatus(next);
        if (status?.pending && next.generation !== status.generation) {
          setMessage("Router reloaded.");
        }
        if (!next.pending) return;
      } catch {
        if (stopped) return;
        if (!status?.pending) {
          setMessage(
            "Could not check hot reload status. Reopen Settings to retry.",
          );
          return;
        }
        setMessage("Waiting for the router to reconnect.");
      }
      timer = window.setTimeout(check, 2000);
    }
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [status?.pending, status?.generation]);

  async function requestReload() {
    setSending(true);
    setMessage("");
    try {
      const result = await post<ReloadStatus>(path);
      setStatus({ ...result, enabled: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  }

  if (status?.enabled === false) {
    return (
      <p className="hint">
        Hot reload is unavailable. The router must run with{" "}
        <code>python -m gateway.serve</code> to reload after requests finish.
      </p>
    );
  }
  if (!status?.enabled) return message ? <p role="alert">{message}</p> : null;
  return (
    <div className="setting-row">
      <div>
        <strong>Hot reload</strong>
        <p>
          Load code already installed on this server after active requests
          finish. This keeps the listener open and skips downloads.
        </p>
        <p role="status">
          {message ||
            (status.pending && "Waiting for active requests to finish.")}
        </p>
      </div>
      <button
        type="button"
        disabled={busy || sending || status.pending}
        onClick={() => {
          if (
            window.confirm("Load installed code once active requests finish?")
          )
            void requestReload();
        }}
      >
        {status.pending ? "Reload pending" : "Reload router"}
      </button>
    </div>
  );
}
