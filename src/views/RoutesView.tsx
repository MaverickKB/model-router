import { Plus, Route as RouteIcon } from "lucide-react";
import { newRoute, RouteEditor } from "../editors";
import { useState } from "react";
import { canLeave } from "../draftGuard";
import { RouteAccess } from "./RoutesViewAccess";
import { RoutesMap } from "../map/RoutesMap";
import type {
  Client,
  ObservedCaller,
  Config,
  Engine,
  EngineView,
  Job,
  Route,
  RouteMap,
} from "../types";
export function RoutesView({
  config,
  callers,
  engines,
  activeRoute,
  onSelect,
  save,
  onDelete,
  topology,
  jobs,
  serverTime,
  onCaller,
  onEngine,
  onJob,
}: {
  config: Config;
  callers?: ObservedCaller[];
  engines: EngineView[];
  activeRoute: Route | null;
  onSelect: (value: Route | null) => void;
  save: (config: Config) => Promise<Config>;
  onDelete: () => Promise<void>;
  topology?: RouteMap;
  jobs: Job[];
  serverTime?: number;
  onCaller: (caller: Client) => void;
  onEngine: (engine: Engine) => void;
  onJob: (job: Job) => void;
}) {
  const [mode, setMode] = useState<"map" | "details" | "test">("map");
  const [testRoute, setTestRoute] = useState<string>();
  const current = activeRoute ? "details" : mode;
  function changeMode(next: typeof mode) {
    if (next === current || !canLeave()) return;
    if (next === "test") setTestRoute(activeRoute?.id);
    setMode(next);
    onSelect(null);
  }
  function editRoute(route: Route) {
    if (route.id === activeRoute?.id || !canLeave()) return;
    setMode("details");
    onSelect(route);
  }
  return (
    <>
      <div className="filter-tabs routes-mode" aria-label="Routes view">
        <button
          aria-pressed={current === "map"}
          className={current === "map" ? "selected" : ""}
          onClick={() => changeMode("map")}
        >
          Map
        </button>
        <button
          aria-pressed={current === "details"}
          className={current === "details" ? "selected" : ""}
          onClick={() => changeMode("details")}
        >
          Details
        </button>
        <button
          aria-pressed={current === "test"}
          className={current === "test" ? "selected" : ""}
          onClick={() => changeMode("test")}
        >
          Test a policy
        </button>
      </div>
      {current !== "details" && (
        <RouteAccess
          key={current}
          config={config}
          engines={engines}
          topology={topology}
          callers={callers || []}
          onCaller={onCaller}
          initialRoute={current === "test" ? testRoute : undefined}
          test={current === "test"}
        />
      )}
      {current === "map" && (
        <RoutesMap
          config={config}
          callers={callers}
          engines={engines}
          topology={topology}
          jobs={jobs}
          serverTime={serverTime}
          save={save}
          editCaller={onCaller}
          editRoute={editRoute}
          editEngine={onEngine}
          inspectJob={onJob}
        />
      )}
      {current === "details" && (
        <div className={"management " + (activeRoute ? "has-selection" : "")}>
          <div className="record-list">
            <h2>
              Routes<span>{config.routes.length}</span>
            </h2>
            <p>Choose the name an app uses as its model.</p>
            {config.routes.map((r) => (
              <button
                key={r.id}
                className={activeRoute?.id === r.id ? "selected" : ""}
                onClick={() => editRoute(r)}
              >
                <RouteIcon size={17} />
                <span>
                  <strong>{r.name}</strong>
                  <small>
                    {r.purpose || "Routing policy"} ·{" "}
                    {r.require_caller_key
                      ? "Caller key required"
                      : r.internal_free_only
                        ? "Keyless on LAN or Tailscale only"
                        : "Requires matching access"}
                  </small>
                </span>
                <span
                  className={
                    "status-dot " + (r.enabled ? "available" : "disabled")
                  }
                />
              </button>
            ))}
          </div>
          {activeRoute ? (
            <RouteEditor
              key={activeRoute.id}
              initial={activeRoute}
              topology={topology}
              config={config}
              engines={engines}
              save={save}
              onClose={() => {
                setMode("details");
                onSelect(null);
              }}
              onDelete={onDelete}
            />
          ) : (
            <div className="detail-empty">
              <RouteIcon size={30} strokeWidth={1.3} />
              <h2>Choose a route to edit</h2>
              <p>Set the primary engine, backup and model preferences.</p>
              <button onClick={() => editRoute(newRoute())}>
                <Plus size={16} />
                Add route
              </button>
            </div>
          )}{" "}
        </div>
      )}
    </>
  );
}
