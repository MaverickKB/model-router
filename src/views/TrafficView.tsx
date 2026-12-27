import { useState } from "react";
import type { EngineView, Job } from "../types";
import { workloadLabel } from "../workload";
import { currentRequests } from "../request-status";
import { isActive, isError, searchText } from "./request-history";
import { sourceTimeLabel } from "../source-time";
import { credentialLabel, resultReason } from "./request-result";
import { callerClientLabel } from "../caller-identity";
import { DebugPanel } from "./DebugPanel";
import "./traffic.css";

const filters = [
  "All",
  "Active",
  "Errors",
  "Denied",
  "Completed",
  "Cancelled",
  "Running",
  "Waiting",
  "Recovering",
  "Routing",
  "Orphaned",
] as const;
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
  const requests = currentRequests(events);
  requests.sort((a, b) => b.ts - a.ts);
  let active = 0;
  for (const event of requests) {
    if (isActive(event)) active++;
    if (filter === "Active") {
      if (!isActive(event)) continue;
    } else if (filter === "Errors") {
      if (!isError(event)) continue;
    } else if (filter !== "All" && event.status !== filter.toLowerCase()) {
      continue;
    }
    if (needle) {
      const text = [
        searchText(event),
        event.http_status,
        credentialLabel(event),
        resultReason(event),
        engineName(event, engines),
      ]
        .join(" ")
        .toLowerCase();
      if (!text.includes(needle)) continue;
    }
    visible.push(event);
  }

  return (
    <section className="traffic-page">
      <div className="section-heading">
        <div>
          <h1>Traffic</h1>
          <p>
            {active} active · {visible.length} of {requests.length} recent
            requests shown, including console tests.
            {requests.length > 0 && (
              <>
                {" "}
                Start times from{" "}
                {sourceTimeLabel(requests[requests.length - 1].ts)} to{" "}
                {sourceTimeLabel(requests[0].ts)} (local).
              </>
            )}
          </p>
        </div>
      </div>
      <DebugPanel />
      <div className="traffic-filters">
        <input
          className="traffic-search"
          aria-label="Search traffic"
          placeholder="Caller, route, error or session…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div
          className="traffic-filter-buttons"
          role="group"
          aria-label="Filter by result"
        >
          {filters.map((value) => (
            <button
              key={value}
              className={filter === value ? "active" : ""}
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {value}
            </button>
          ))}
        </div>
      </div>
      <section className="paper traffic-table-card">
        <table className="traffic-table" aria-label="Recent requests">
          <thead>
            <tr>
              <th>Started</th>
              <th>Caller / source</th>
              <th>Route or model requested</th>
              <th>Result</th>
              <th>Engine / tokens</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((event) => {
              const caller = event.caller;
              const reason = resultReason(event);
              const tokens = tokenLabel(event);
              const engine = engineName(event, engines);
              let name = "Caller not recorded";
              if (caller) {
                name = workloadLabel(caller);
                if (name === "Unknown agent") name = callerClientLabel(caller);
              }
              return (
                <tr key={event.id} onClick={() => onSelect(event)}>
                  <td className="traffic-time">{sourceTimeLabel(event.ts)}</td>
                  <td className="traffic-caller">
                    {name}
                    <small>
                      {caller?.source_label || caller?.source_address}
                    </small>
                    <small>
                      {credentialLabel(event)}
                      {caller?.account_id && <> · {caller.name}</>}
                      {caller?.policy_id &&
                        !caller.account_id &&
                        event.client && <> · {event.client}</>}
                    </small>
                  </td>
                  <td className="traffic-route">
                    <span className="traffic-mobile-label">Requested </span>
                    {event.requested || event.decision?.route || "Not recorded"}
                  </td>
                  <td className="traffic-result">
                    <span className={`traffic-status ${event.status}`}>
                      {event.status}
                    </span>
                    {event.http_status && (
                      <span className="traffic-http">
                        HTTP {event.http_status}
                      </span>
                    )}
                    {reason && <small>{reason}</small>}
                  </td>
                  <td className="traffic-destination">
                    <span className="traffic-mobile-label">Engine </span>
                    {engine || "None recorded"}
                    {event.model && <small>{event.model}</small>}
                    {tokens && (
                      <small>
                        <span>{tokens}</span> tokens
                      </small>
                    )}
                  </td>
                  <td className="traffic-details">
                    <button
                      aria-label={`View ${event.status} request from ${name} at ${sourceTimeLabel(event.ts)}`}
                    >
                      View
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && (
          <p className="hint traffic-empty">
            {requests.length
              ? "No requests match this filter."
              : "Send a request from an app to see its result here."}
          </p>
        )}
      </section>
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
