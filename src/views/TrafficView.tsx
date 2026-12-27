import { useState } from "react";
import type { EngineView, Job } from "../types";
import { workloadLabel } from "../workload";
import { currentRequests } from "../request-status";
import { isActive, isError, searchText } from "./request-history";
import { sourceTimeLabel } from "../source-time";
import { durationLabel, rateLabel } from "../performance-format";
import { DebugPanel } from "./DebugPanel";
import "./traffic.css";

const filters = ["All", "Active", "Running", "Waiting", "Recovering", "Routing", "Errors", "Orphaned", "Completed"] as const;
type Filter = (typeof filters)[number];

export function TrafficView({
  events,
  engines,
  onSelect,
}: {
  events: Job[];
  engines: EngineView[];
  onSelect: (event: Job) => void;
}) {
  const [filter, setFilter] = useState<Filter>("All");
  const [search, setSearch] = useState("");
  const visible: Job[] = [];
  const needle = search.trim().toLowerCase();
  for (const event of currentRequests(events)) {
    if (filter === "Active") {
      if (!isActive(event)) continue;
    } else if (filter === "Errors") {
      if (!isError(event) && event.status !== "cancelled") continue;
    } else if (filter !== "All" && event.status !== filter.toLowerCase()) {
      continue;
    }
    if (needle && !searchText(event).includes(needle)) continue;
    visible.push(event);
  }

  return (
    <section className="traffic-page">
      <div className="section-heading">
        <div>
          <h1>Traffic</h1>
          <p>
            Requests passing through the router. Metadata stays on; payload
            capture is opt-in and bounded.
          </p>
        </div>
        <div className="traffic-filters">
          <input
            className="traffic-search"
            aria-label="Search traffic"
            placeholder="Search agent, job, session…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="traffic-filter-buttons">
            {filters.map(
              (value) => (
                <button
                  key={value}
                  className={filter === value ? "active" : ""}
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {value}
                </button>
              ),
            )}
          </div>
        </div>
      </div>

      <section className="paper traffic-table-card">
        <div className="traffic-table-scroll">
          <table className="traffic-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Caller / source</th>
                <th>Requested</th>
                <th>Route</th>
                <th>Engine</th>
                <th>Status</th>
                <th>Kind</th>
                <th>Elapsed</th>
                <th>Queue</th>
                <th>Upstream</th>
                <th>Tokens</th>
                <th>First chunk</th>
                <th>Output rate</th>
                <th>Attempts</th>
                <th>Last attempt</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((event) => (
                <tr key={event.id}>
                  <td>{sourceTimeLabel(event.ts)}</td>
                  <td className="traffic-caller">
                    <button
                      className="text-button"
                      onClick={() => onSelect(event)}
                      title="Inspect request and caller"
                    >
                      {event.caller ? workloadLabel(event.caller) : "Caller not recorded"}
                    </button>
                    <small className="traffic-model">
                      {event.caller?.source_label || event.caller?.source_address}
                      {event.caller?.account_id && <> · {event.caller.name}</>}
                      {!event.caller && event.client}
                    </small>
                  </td>
                  <td>{event.requested}</td>
                  <td>{event.decision?.route ?? ""}</td>
                  <td>
                    {engineName(event, engines)}
                    {event.model ? (
                      <small className="traffic-model">{event.model}</small>
                    ) : null}
                  </td>
                  <td>
                    <span className={`traffic-status ${event.status}`}>
                      {event.status}
                    </span>
                    {event.http_status ? (
                      <small className="traffic-http">{event.http_status}</small>
                    ) : null}
                  </td>
                  <td>{event.protocol || (event.stream ? "stream" : "json")}</td>
                  <td>
                    {event.elapsed_ms !== undefined
                      ? durationLabel(event.elapsed_ms)
                      : ""}
                  </td>
                  <td>{queueLabel(event)}</td>
                  <td>
                    {event.performance?.upstream_ms !== undefined
                      ? durationLabel(event.performance.upstream_ms)
                      : ""}
                  </td>
                  <td>{tokenLabel(event)}</td>
                  <td>
                    {event.performance?.first_chunk_ms !== null &&
                    event.performance?.first_chunk_ms !== undefined
                      ? durationLabel(event.performance.first_chunk_ms)
                      : ""}
                  </td>
                  <td>
                    {event.performance?.tokens_per_second !== null &&
                    event.performance?.tokens_per_second !== undefined
                      ? rateLabel(
                          event.performance.tokens_per_second,
                          event.performance.tokens_estimated,
                        )
                      : ""}
                  </td>
                  <td>{event.attempts?.length ?? ""}</td>
                  <td>{lastAttemptLabel(event)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 && (
            <p className="hint traffic-empty">No requests match this filter.</p>
          )}
        </div>
      </section>

      <DebugPanel />
    </section>
  );
}

function engineName(event: Job, engines: EngineView[]) {
  if (event.engine) return event.engine;
  if (!event.engine_id) return "";
  for (const engine of engines) {
    if (engine.id === event.engine_id) return engine.name;
  }
  return event.engine_id;
}

function queueLabel(event: Job) {
  if (event.performance?.queue_ms !== undefined) {
    return durationLabel(event.performance.queue_ms);
  }
  if (!event.attempts?.length) return "";
  const last = event.attempts[event.attempts.length - 1];
  if (last.queue_ms !== undefined) {
    return durationLabel(last.queue_ms);
  }
  return "";
}

function lastAttemptLabel(event: Job) {
  if (event.code) return event.code;
  if (!event.attempts?.length) return "";
  const last = event.attempts[event.attempts.length - 1];
  return last.status ?? "";
}

function tokenLabel(event: Job) {
  // A usage block carries both sides of the charge. Show the total so the
  // column matches the request dialog and the usage report.
  const usage = event.usage;
  if (usage) {
    const total = usage.prompt_tokens + usage.completion_tokens;
    return countLabel(total, usage.estimated);
  }
  // Older requests have no usage block; only the served output is known.
  const performance = event.performance;
  if (!performance) return "";
  const completion = countLabel(
    performance.completion_tokens,
    performance.tokens_estimated,
  );
  return completion + " out";
}

function countLabel(value: number, estimated: boolean) {
  const text = value.toLocaleString("en-US");
  return estimated ? "≈ " + text : text;
}
