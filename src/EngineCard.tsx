import { ChevronDown, Cloud, Cpu, RefreshCw, Settings2 } from "lucide-react";
import { useState } from "react";
import { when } from "./components";
import type { Config, Engine, EngineView, Model } from "./types";
import { catalogHelp, engineHost, engineUrls } from "./engine-addresses";
import { EnginePerformance } from "./EnginePerformance";
import type { EnginePerformanceProps } from "./EnginePerformance";
import "./engine-card.css";

function engineStatus(engine: EngineView): string {
  if (!engine.enabled) return "Disabled";
  if (engine.draining) return "Paused for new requests";
  switch (engine.status) {
    case "available":
      if (!engine.models.some((model) => model.enabled !== false))
        return "No eligible models";
      if (engine.inflight >= engine.max_inflight) return "At capacity";
      return "Catalog available";
    case "draining":
      return "Temporarily paused";
    case "unconfigured":
      return "Choose models in settings";
    case "stale":
      return "Model list expired";
    case "unavailable":
      return "Cooling down";
    case "offline":
      return "Offline";
    default:
      return "Checking connection";
  }
}

function modelStatus(engine: EngineView, model: Model): string {
  if (engine.status !== "available" || engine.draining || !engine.enabled)
    return engineStatus(engine);
  if (model.enabled === false) return "Excluded or unavailable";
  if (engine.inflight >= engine.max_inflight) return "At capacity";
  return "Eligible for matching routes";
}

function removalMessage(engine: EngineView, config?: Config) {
  const lines = [
    `Remove ${engine.name} and ignore its addresses during discovery?`,
    "Apps using this engine may lose access. Routes that select engines automatically may switch to another destination.",
  ];
  if (config) {
    const references = [];
    for (const route of config.routes) {
      if (
        route.primary.engine_ids.includes(engine.id) ||
        route.fallback?.engine_ids.includes(engine.id)
      )
        references.push(`Route: ${route.name}`);
    }
    for (const policy of [...config.clients, ...config.account_levels]) {
      if (policy.engine_ids.includes(engine.id))
        references.push(`Access: ${policy.name}`);
    }
    if (references.length) lines.push("Direct references:", ...references);
  }
  return lines.join("\n");
}

export function EngineCard({
  engine: e,
  config,
  onEdit,
  onChange,
  onRefresh,
  onRemove,
  onMerge,
  performance,
}: {
  engine: EngineView;
  config?: Config;
  performance: EnginePerformanceProps;
  onEdit: () => void;
  onChange: (c: Partial<Engine>) => Promise<void>;
  onRefresh: () => Promise<void>;
  onRemove: () => Promise<void>;
  onMerge: () => void;
}) {
  const [open, setOpen] = useState((e.aliases?.length ?? 0) > 0);
  const host = engineHost(e);
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }
  function remove() {
    if (e.inflight || !window.confirm(removalMessage(e, config))) return;
    void run(onRemove);
  }
  return (
    <article
      className={
        "engine-card paper " + (e.status === "available" ? "" : "unavailable")
      }
      data-engine-id={e.id}
    >
      <div className="engine-top">
        <div
          className={
            "engine-orbit " + e.status + (e.inflight > 0 ? " busy" : "")
          }
        >
          {e.kind === "cloud" ? (
            <Cloud size={25} strokeWidth={1.5} />
          ) : (
            <Cpu size={25} strokeWidth={1.5} />
          )}
          <span aria-hidden="true">{e.inflight}</span>
        </div>
        <button
          className="engine-title"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <div>
            <h2>{e.name}</h2>
            <span className="tag">
              {e.kind === "local" ? "Local" : "Cloud"}
            </span>
          </div>
          <p>
            {host}
            {e.aliases?.length ? ` · ${engineUrls(e).length} addresses` : ""}
            {e.members.length > 1 ? ` · ${e.members.length} members` : ""}
          </p>
          <span className="engine-status">
            <i className={"status-dot " + e.status} />
            {engineStatus(e)}
            {e.models.length
              ? ` · ${e.models.length} model${e.models.length === 1 ? "" : "s"}`
              : ""}
            {` · ${e.inflight} active request${e.inflight === 1 ? "" : "s"}`}
          </span>
        </button>
        <div className="engine-controls">
          <button
            className="icon-button"
            onClick={onEdit}
            aria-label={`Settings for ${e.name}`}
          >
            <Settings2 size={18} />
          </button>
          <button
            className="icon-button"
            aria-label={`${open ? "Collapse" : "Expand"} ${e.name}`}
            onClick={() => setOpen(!open)}
          >
            <span className="engine-manage">{open ? "Hide" : "Manage"}</span>
            <ChevronDown size={19} className={open ? "rotated" : ""} />
          </button>
        </div>
      </div>
      {e.enabled &&
        (e.status === "offline" || e.status === "stale" || e.error) && (
          <div className="engine-recovery">
            <p>
              {e.error && `${e.error}. `}
              {catalogHelp(e.error)}
            </p>
            <button className="text-button" onClick={onEdit}>
              Edit connection
            </button>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => void run(onRefresh)}
            >
              Retry
            </button>
          </div>
        )}
      {(!e.enabled || e.draining) && (
        <div className="engine-resume">
          <button
            disabled={busy}
            onClick={() =>
              void run(() => onChange({ enabled: true, draining: false }))
            }
          >
            {e.enabled ? "Resume new requests" : "Enable engine"}
          </button>
        </div>
      )}
      {!open && e.models.length > 0 && (
        <div className="model-preview">
          {e.models.slice(0, 3).map((m) => (
            <span key={m.id}>{m.id}</span>
          ))}
          {e.models.length > 3 && <span>+{e.models.length - 3}</span>}
        </div>
      )}
      {open && (
        <div className="engine-detail">
          <div className="engine-addresses">
            <strong>Preferred address</strong>
            <p>{e.base_url}</p>
            {!!e.aliases?.length && (
              <>
                <strong>Also known as</strong>
                {e.aliases.map((url) => (
                  <p key={url}>{url}</p>
                ))}
              </>
            )}
            <button className="text-button" onClick={onMerge}>
              Merge duplicate engine
            </button>
          </div>
          <div className="model-list">
            {e.models.map((m) => (
              <div className="model-row" key={m.id}>
                <span className="model-mark">
                  <Cpu size={14} />
                </span>
                <div>
                  <strong>{m.id}</strong>
                  <small>
                    {m.capabilities.join(" · ")}
                    {m.context_length
                      ? ` · ${Math.round(m.context_length / 1024)}K context`
                      : ""}
                  </small>
                </div>
                <span className="tag">{modelStatus(e, m)}</span>
              </div>
            ))}
            {e.models.length > 0 && (
              <p className="hint">
                Routes and caller permissions decide which apps can use these
                models.
              </p>
            )}
          </div>
          <EnginePerformance {...performance} />
          <div className="engine-foot">
            <span>
              Model list checked {when(e.checked_at)}
              {e.last_success
                ? ` · Last successful response ${when(e.last_success)}`
                : ""}
            </span>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => void run(onRefresh)}
            >
              <RefreshCw size={13} />
              Refresh
            </button>
          </div>
          <div className="engine-foot">
            {e.enabled && !e.draining && (
              <button
                disabled={busy}
                onClick={() => void run(() => onChange({ draining: true }))}
              >
                Pause new requests
              </button>
            )}
            {e.enabled && (
              <button
                className="text-button"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      `Disable ${e.name}? New requests will need another engine. You can enable it again here.`,
                    )
                  )
                    void run(() => onChange({ enabled: false }));
                }}
              >
                Disable engine
              </button>
            )}
            <button
              className="text-button danger"
              disabled={busy || e.inflight > 0}
              onClick={remove}
            >
              Remove engine
            </button>
          </div>
          {e.inflight > 0 && (
            <p className="hint">
              Active requests can finish while paused. Removal is available once
              they finish.
            </p>
          )}
        </div>
      )}
    </article>
  );
}
