import { useEffect, useState } from "react";
import { api } from "../api";
import { clockLabel, count } from "./format";
import type { PortalUsageHistory } from "./types";

const WINDOWS: [keyof PortalUsageHistory["ranges"], string][] = [
  ["day", "Today"],
  ["week", "7 days"],
  ["month", "30 days"],
  ["all_time", "All time"],
];

function tokens(value: number): string {
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(2) + "M";
  if (value >= 1_000) return (value / 1_000).toFixed(1) + "k";
  return String(value);
}

function money(value: number, currency: string): string {
  if (!currency) return "—";
  return currency + " " + value.toFixed(4);
}

export function PortalUsage({ onError }: { onError: (message: string) => void }) {
  const [history, setHistory] = useState<PortalUsageHistory | null>(null);
  useEffect(() => {
    api<PortalUsageHistory>("/api/v1/portal/usage")
      .then(setHistory)
      .catch((e) => onError(e instanceof Error ? e.message : String(e)));
  }, [onError]);
  if (!history) {
    return (
      <section className="portal-page">
        <h1>Usage</h1>
        <p className="hint">Reading your usage…</p>
      </section>
    );
  }
  return (
    <section className="portal-page">
      <div className="section-heading">
        <div>
          <h1>Usage</h1>
          <p>
            Tokens spent through your keys, by day, week, 30 days and all time.
          </p>
        </div>
      </div>
      {history.live && (
        <div className="permission-group">
          <h2>Current window</h2>
          <p className="hint">
            {history.live.max_tokens === null
              ? count(history.live.used) + " tokens used · no token limit"
              : count(history.live.used) +
                " of " +
                count(history.live.max_tokens) +
                " tokens · resets " +
                clockLabel(history.live.resets_at)}
          </p>
        </div>
      )}
      <div className="permission-group">
        <h2>History</h2>
        <table className="usage-table">
          <thead>
            <tr>
              <th>Window</th>
              <th>Prompt</th>
              <th>Completion</th>
              <th>Estimated</th>
              <th>Total</th>
              <th>Requests</th>
              <th>Est. charge</th>
            </tr>
          </thead>
          <tbody>
            {WINDOWS.map(([key, label]) => {
              const totals = history.ranges[key];
              return (
                <tr key={key}>
                  <td>{label}</td>
                  <td>{count(totals.prompt_tokens)}</td>
                  <td>{count(totals.completion_tokens)}</td>
                  <td>{count(totals.estimated_tokens)}</td>
                  <td>{tokens(totals.total_tokens)}</td>
                  <td>{count(totals.requests)}</td>
                  <td>{money(history.charge[key], history.currency)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {history.currency === "" && (
          <p className="hint">
            Your administrator has not set model prices, so only token counts
            are shown.
          </p>
        )}
      </div>
      {history.keys.length > 0 && (
        <div className="permission-group">
          <h2>Per API key</h2>
          <table className="usage-table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Today</th>
                <th>30 days</th>
                <th>All time</th>
              </tr>
            </thead>
            <tbody>
              {history.keys.map((key) => (
                <tr key={key.key_id}>
                  <td>{key.name}</td>
                  <td>{tokens(key.ranges.day.total_tokens)}</td>
                  <td>{tokens(key.ranges.month.total_tokens)}</td>
                  <td>{tokens(key.ranges.all_time.total_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history.models.length > 0 && (
        <div className="permission-group">
          <h2>Per model</h2>
          <table className="usage-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>30 days</th>
                <th>All time</th>
              </tr>
            </thead>
            <tbody>
              {history.models.map((model) => (
                <tr key={model.model}>
                  <td>{model.model}</td>
                  <td>{tokens(model.month.total_tokens)}</td>
                  <td>{tokens(model.all_time.total_tokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
