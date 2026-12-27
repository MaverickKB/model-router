import { ChevronDown, ChevronRight, Clock3, Search, X } from "lucide-react";
import { useId, useState } from "react";
import type { Job } from "../types";
import { callerClientLabel, callerDisplayName } from "../caller-identity";
import { sourceTimeLabel } from "../source-time";
import { workloadLabel } from "../workload";
import { activeLabels, currentRequests } from "../request-status";
import { callerActivity, failureReason, groupRequestHistory } from "./request-history";
import "./activity-history.css";

type Filter = "All" | "Active" | "Errors";

export function ActivityRail({
  events,
  engines,
  hover,
  onHover,
  onSelect,
}: {
  events: Job[];
  engines: { inflight: number }[];
  hover: Job | null;
  onHover: (job: Job | null) => void;
  onSelect: (job: Job) => void;
}) {
  const [filter, setFilter] = useState<Filter>("All");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<{ key: string; label: string } | null>(null);
  const [expandedSources, setExpandedSources] = useState<Set<string>>(
    new Set(),
  );
  const [collapsedMatches, setCollapsedMatches] = useState<Set<string>>(
    new Set(),
  );
  const listPrefix = useId();
  const narrowed = filter !== "All" || Boolean(search.trim()) || !!selected;
  const history = groupRequestHistory(events, filter, search, selected?.key);
  const inflight = engines.reduce(
    (total, engine) => total + (engine.inflight || 0),
    0,
  );
  const labels = activeLabels(currentRequests(events));
  const toggle = (id: string) => {
    const update = narrowed ? setCollapsedMatches : setExpandedSources;
    update((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return (
    <aside className="activity-rail" aria-label="Request history">
      <div className="rail-head">
        <h2>Request history</h2>
        <p
          className="history-count"
          title="Counts cover the request history loaded in this view."
        >
          {history.total} recent {history.total === 1 ? "request" : "requests"}{" "}
          · {history.sources} {history.sources === 1 ? "source" : "sources"}
          {history.missingSource > 0 && (
            <small>{history.missingSource} without a recorded source</small>
          )}
        </p>
        <div className="rail-filters">
          {(["All", "Active", "Errors"] as const).map((value) => (
            <button
              key={value}
              className={value === filter ? "active" : ""}
              aria-pressed={value === filter}
              onClick={() => {
                setFilter(value);
                setCollapsedMatches(new Set());
              }}
            >
              {value}
            </button>
          ))}
        </div>
        <label className="search">
          <Search size={14} />
          <input
            aria-label="Search requests"
            placeholder="Search agent, job, session…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setCollapsedMatches(new Set());
            }}
          />
        </label>
        {selected && (
          <button
            className="selected-caller"
            aria-label={`Clear caller filter for ${selected.label}`}
            onClick={() => {
              setSelected(null);
              setCollapsedMatches(new Set());
            }}
          >
            {selected.label}<X size={13} />
          </button>
        )}
        {narrowed && (
          <p className="history-matches" role="status">
            {history.matched} matching{" "}
            {history.matched === 1 ? "request" : "requests"}
          </p>
        )}
      </div>
      <div className="jobs request-history-groups">
        {history.groups.map((group) => {
          const expanded = narrowed
            ? !collapsedMatches.has(group.id)
            : expandedSources.has(group.id);
          const listId = `${listPrefix}-${group.id}`;
          const source = group.displayName || "Source not recorded";
          return (
            <section
              className="request-source"
              key={group.id}
              aria-label={`Request history for ${source}`}
            >
              <button
                className="request-source-toggle"
                aria-expanded={expanded}
                aria-controls={listId}
                onClick={() => toggle(group.id)}
              >
                <span className="request-source-heading">
                  <strong>{source}</strong>
                  {group.address && group.address !== source && (
                    <small className="request-source-address">{group.address}</small>
                  )}
                  {expanded ? (
                    <ChevronDown size={15} />
                  ) : (
                    <ChevronRight size={15} />
                  )}
                </span>
                <span className="request-source-total">
                  {narrowed
                    ? `${group.jobs.length} matching of ${group.total}`
                    : group.total}{" "}
                  {group.total === 1 ? "request" : "requests"}
                </span>
                <span className="request-source-counts">
                  <span className={group.counts.active ? "has-active" : ""}>
                    {group.counts.active} active
                  </span>
                  <span className={group.counts.error ? "has-errors" : ""}>
                    {group.counts.error}{" "}
                    {group.counts.error === 1 ? "error" : "errors"}
                  </span>
                  <span>{group.counts.completed} completed</span>
                  <span>{group.counts.cancelled} cancelled</span>
                  {group.counts.other > 0 && (
                    <span>{group.counts.other} other</span>
                  )}
                </span>
                <span className="request-source-last">
                  Last request {sourceTimeLabel(group.latestSeen)}
                </span>
              </button>
              {!selected && (
                <CallerRows
                  jobs={group.jobs}
                  onFilter={(key, label) => {
                    setSelected({ key, label });
                    setCollapsedMatches(new Set());
                  }}
                />
              )}
              {group.latestFailure && (
                <p className="request-source-error">
                  <strong>Latest error</strong>
                  {group.latestFailure}
                </p>
              )}
              <div
                className="request-source-history"
                id={listId}
                hidden={!expanded}
              >
                {expanded &&
                  group.jobs.map((job) => {
                    const reason = failureReason(job);
                    const software = job.caller
                      ? callerClientLabel(job.caller)
                      : "Client metadata not recorded";
                    let context = software;
                    if (job.caller?.identity_basis === "operator_test") {
                      context = `${callerDisplayName(job.caller)} · Console test`;
                    } else if (job.caller) {
                      context = `${workloadLabel(job.caller)} · ${software}`;
                    }
                    return (
                      <button
                        key={job.id}
                        data-job-id={job.id}
                        className={`request-history-row ${hover?.id === job.id ? "highlighted" : ""}`}
                        onMouseEnter={() => onHover(job)}
                        onFocus={() => onHover(job)}
                        onMouseLeave={() => onHover(null)}
                        onBlur={() => onHover(null)}
                        onClick={() => onSelect(job)}
                      >
                        <span className="request-row-heading">
                          <strong>{job.decision?.route || job.requested || job.model || job.protocol}</strong>
                          <ChevronRight size={13} />
                        </span>
                        <span className="request-row-time">
                          {sourceTimeLabel(job.ts)}
                        </span>
                        <span className="request-row-state">
                          <span className={`status-dot ${job.status}`} />
                          {job.status}
                          {job.elapsed_ms != null && (
                            <span>{(job.elapsed_ms / 1000).toFixed(1)}s</span>
                          )}
                        </span>
                        <span className="request-row-context">{context}</span>
                        {reason ? (
                          <p className="request-row-error">{reason}</p>
                        ) : (
                          job.model && (
                            <p className="request-row-model">{job.model}</p>
                          )
                        )}
                      </button>
                    );
                  })}
              </div>
            </section>
          );
        })}
        {!history.groups.length && (
          <div className="rail-empty">
            <Clock3 size={23} />
            <p>
              {events.length
                ? "No matching requests"
                : "Your next request appears here."}
            </p>
            {!events.length && <small>Expand a source to inspect each request.</small>}
          </div>
        )}
      </div>
      <div className="rail-footer">
        <span
          className={
            "status-dot " + (inflight > 0 ? "running pulse" : "available")
          }
        />
        {labels.length > 0
          ? `${labels.join(" · ")} · Engine slots in use · ${inflight}`
          : inflight > 0
            ? `Engine slots in use · ${inflight}`
            : "Live routing activity"}
      </div>
    </aside>
  );
}

function CallerRows({
  jobs,
  onFilter,
}: {
  jobs: Job[];
  onFilter: (key: string, label: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const rows = callerActivity(jobs);
  if (!rows.length) return null;
  const active = rows.filter((row) => row.active > 0);
  const limit = Math.max(3, active.length);
  const visible = showAll ? rows : rows.slice(0, limit);
  return (
    <div className="caller-rows">
      {visible.map((row) => (
        <button
          key={row.key}
          className={row.active ? "caller-row live" : "caller-row"}
          aria-label={`Filter by ${row.label}, ${row.active} live of ${row.total}`}
          title={`Filter requests · ${workloadLabel(row.caller, "full")}`}
          onClick={() => onFilter(row.key, row.label)}
        >
          <span>{row.label}</span>
          <small>
            {row.active > 0 && <strong>{row.active} live</strong>}
            {row.total} {row.total === 1 ? "call" : "calls"}
          </small>
        </button>
      ))}
      {rows.length > limit && (
        <button className="caller-more" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show ${rows.length - limit} more`}
        </button>
      )}
    </div>
  );
}
