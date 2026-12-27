import { useEffect, useState } from "react";
import { api } from "../api";
import { count } from "./format";
import type { PortalUsageHistory } from "./types";
import { UsageMeter } from "./UsageMeter";

type Period = keyof PortalUsageHistory["ranges"];
const periods: [Period, string][] = [
  ["day", "Today"],
  ["week", "7 days"],
  ["month", "30 days"],
  ["all_time", "All time"],
];

export function PortalUsage() {
  const [history, setHistory] = useState<PortalUsageHistory | null>(null);
  const [period, setPeriod] = useState<Period>("day");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function load() {
      setBusy(true);
      try {
        const report = await api<PortalUsageHistory>("/api/v1/portal/usage", {
          signal,
        });
        if (signal.aborted) return;
        setHistory(report);
        setError("");
      } catch {
        if (!signal.aborted)
          setError("Could not refresh usage. Figures may be out of date.");
      } finally {
        if (!signal.aborted) {
          setBusy(false);
          timer = window.setTimeout(load, 30_000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [revision]);

  const totals = history?.ranges[period];
  return (
    <section className="portal-page">
      <div className="section-heading">
        <div>
          <h1>Usage</h1>
          <p>
            {history &&
              "Updated " +
                new Date(history.generated_at * 1000).toLocaleTimeString() +
                " · "}
            Refreshes every 30 seconds
          </p>
        </div>
        <button
          className="subtle"
          disabled={busy}
          onClick={() => setRevision(revision + 1)}
        >
          {busy ? "Refreshing…" : "Refresh usage"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {history?.live && (
        <div className="permission-group">
          <h2>Current account limits</h2>
          <UsageMeter usage={history.live} />
        </div>
      )}
      {history && totals && (
        <div className="permission-group">
          <h2>Usage history</h2>
          <p className="hint">
            These periods use UTC calendar days and include today. Changing the
            view keeps your budget and reset time the same.
          </p>
          <div
            role="group"
            className="portal-periods"
            aria-label="History period"
          >
            {periods.map(([key, label]) => (
              <button
                key={key}
                aria-pressed={period === key}
                onClick={() => setPeriod(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <dl className="portal-facts">
            <dt>Total tokens</dt>
            <dd>
              <strong>{count(totals.total_tokens)}</strong>
            </dd>
            <dt>Requests</dt>
            <dd>{count(totals.requests)}</dd>
            <dt>Input tokens</dt>
            <dd>{count(totals.prompt_tokens)}</dd>
            <dt>Output tokens</dt>
            <dd>{count(totals.completion_tokens)}</dd>
            <dt>Estimated tokens</dt>
            <dd>{count(totals.estimated_tokens)}</dd>
            {history.currency && (
              <>
                <dt>Base token estimate</dt>
                <dd>
                  {history.currency} {history.charge[period].toFixed(6)}
                </dd>
              </>
            )}
          </dl>
          {history.currency && (
            <p className="hint">
              This estimate uses current token rates before tier adjustments and
              media fees. Check Overview for your account’s billing activity.
            </p>
          )}
          {!history.currency && (
            <p className="hint">The administrator has not set model prices.</p>
          )}
          {history.currency && history.charge.unpriced_tokens > 0 && (
            <p className="hint">
              Charges exclude models without prices. Some usage in your history
              has no price.
            </p>
          )}
          {totals.requests === 0 && <p>No requests in this period.</p>}
          {history.keys.length > 0 && (
            <table className="usage-table">
              <thead>
                <tr>
                  <th>API key</th>
                  <th>Requests</th>
                  <th>Tokens</th>
                </tr>
              </thead>
              <tbody>
                {history.keys.map((key) => (
                  <tr key={key.key_id}>
                    <td>
                      {key.name === key.key_id ? "Revoked key" : key.name}
                      <small>ID · {key.key_id.slice(-8)}</small>
                    </td>
                    <td>{count(key.ranges[period].requests)}</td>
                    <td>{count(key.ranges[period].total_tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {history.models.length > 0 && (
            <table className="usage-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Requests</th>
                  <th>Tokens</th>
                </tr>
              </thead>
              <tbody>
                {history.models.map((model) => (
                  <tr key={model.model}>
                    <td>{model.model}</td>
                    <td>{count(model[period].requests)}</td>
                    <td>{count(model[period].total_tokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
