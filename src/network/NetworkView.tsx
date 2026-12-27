import {
  ChevronDown,
  ChevronRight,
  LockKeyhole,
  Radio,
  Search,
  Server,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { EngineView } from "../types";
import { api } from "../api";
import { plural, timeLabel } from "../components";
import "./network.css";
import type { NetworkReport, NetworkService } from "./types";

export function networkIsScanning(report: NetworkReport): boolean {
  return [
    "queued",
    "presence",
    "service_scan",
    "local_services",
    "full_scan",
  ].includes(report.phase);
}

export function scanStatus(report: NetworkReport): string {
  const labels: Record<string, string> = {
    queued: "Scan queued",
    presence: "Finding network addresses",
    service_scan: "Identifying network services",
    local_services: "Inspecting local listeners",
    full_scan: "Scanning every configured TCP port",
    complete: "Network sweep completed",
    failed: "Network discovery needs attention",
    interrupted: "Network sweep interrupted",
    paused: "Network discovery paused",
    not_started: "Network discovery has not started",
  };
  return labels[report.phase] || report.phase;
}

export function NetworkSummary({
  report,
  onOpen,
}: {
  report: NetworkReport;
  onOpen: () => void;
}) {
  const services = report.hosts.flatMap((h) => h.services);
  const models = services
    .filter((s) => s.status !== "gateway")
    .flatMap((s) => s.models);
  return (
    <button className="network-summary" onClick={onOpen}>
      <Radio size={17} />
      <span>
        <strong>{scanStatus(report)}</strong>
        <small>
          {report.counts?.responding ??
            report.hosts.filter(
              (h) => h.scope === "network" && h.status === "up",
            ).length}{" "}
          responding addresses · {report.counts?.services ?? services.length}{" "}
          observed services · {report.counts?.models ?? models.length} model
          listings
        </small>
      </span>
      <ChevronRight size={17} />
    </button>
  );
}

function modelService(service: NetworkService) {
  return ["model_service", "model_surface", "gateway"].includes(service.status);
}

function serviceLabel(service: NetworkService, engines: EngineView[]) {
  if (!service.engine_id) return "Discovered only";
  const engine = engines.find((item) => item.id === service.engine_id);
  let status = service.catalog_status;
  if (engine) {
    status = engine.status;
    if (engine.draining) status = "paused for new requests";
    if (!engine.enabled) status = "disabled";
  }
  const name = engine?.name || service.engine_name || service.engine_id;
  return `Connected engine · ${name}${status ? " · " + status : ""}`;
}

export function NetworkView({
  report: summary,
  scopeReady,
  onDiscover,
  onConfigureDiscovery,
  onConnect,
  onAddEngine,
  engines = [],
}: {
  onAddEngine?: () => void;
  engines?: EngineView[];
  report: NetworkReport;
  scopeReady: boolean;
  onDiscover: () => void;
  onConfigureDiscovery: () => void;
  onConnect: (service: NetworkService) => void;
}) {
  const [report, setReport] = useState(summary);
  const [page, setPage] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("Responding");
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const params = new URLSearchParams({
          offset: String(page * 25),
          limit: "25",
          query: search,
          category: filter,
        });
        const result = await api<NetworkReport>("/api/v1/network?" + params, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setReport(result);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted)
          setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 3000);
      }
    }
    timer = setTimeout(load, 150);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [page, search, filter]);
  const running = networkIsScanning(report);
  const needsScope = !scopeReady && !running;
  const responding = report.hosts.filter(
    (h) => h.scope === "network" && h.status === "up",
  );
  const covered =
    report.counts?.covered ?? responding.filter((h) => h.scan_complete).length;
  const addressCount = report.counts?.addresses ?? report.hosts.length;
  const respondingCount = report.counts?.responding ?? responding.length;
  const awaitingScan =
    addressCount === 0 &&
    !running &&
    !search &&
    page === 0 &&
    filter === "Responding";
  // The network endpoint applies the query and category before pagination.
  const hosts = report.hosts;
  return (
    <section className="network-view">
      <div className="section-heading">
        <div>
          <h1>Your network</h1>
          <p>
            {engines.length === 0
              ? "No engines connected yet."
              : `${plural(engines.length, "configured engine")}. Manage in Overview.`}{" "}
            Discovery lists services your router can see. Only connected engines
            can receive requests.
          </p>
        </div>
        <div className="network-actions">
          {onAddEngine && (
            <button type="button" onClick={onAddEngine}>
              Enter server URL
            </button>
          )}
          {running && (
            <button
              onClick={async () => {
                try {
                  await api("/api/v1/discover", { method: "DELETE" });
                } catch (e) {
                  setLoadError(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              Cancel scan
            </button>
          )}
          {needsScope ? (
            <button className="primary" onClick={onConfigureDiscovery}>
              Set discovery scope
              <ChevronRight size={15} />
            </button>
          ) : (
            <button onClick={onDiscover} disabled={running}>
              <Radio size={15} />
              {running ? "Scanning…" : "Discover"}
            </button>
          )}
        </div>
      </div>
      <div className="network-progress">
        {!scopeReady && (
          <div
            className="network-setup"
            aria-labelledby="discovery-scope-heading"
          >
            <Radio size={18} />
            <div>
              <strong id="discovery-scope-heading">
                Set a discovery scope before scanning
              </strong>
              <p>
                Know the server address? Enter its URL directly. To find a
                server, choose the addresses you manage in Settings, save the
                scope, then return here and select Discover.
              </p>
            </div>
          </div>
        )}
        {(scopeReady || !awaitingScan) && (
          <>
            <div>
              <strong>{scanStatus(report)}</strong>
              <span>
                {report.ports
                  ? `TCP ${report.ports}`
                  : "Awaiting scan coverage"}
              </span>
            </div>
            {running && (
              <progress
                max="100"
                value={
                  report.phase === "full_scan"
                    ? (report.progress ??
                      (100 * covered) / Math.max(1, responding.length))
                    : undefined
                }
              />
            )}
            <p>
              {scopeReady
                ? report.targets?.join(", ") || "Discovery scope is saved"
                : "No discovery scope is saved"}
              {report.completed_at
                ? ` · Completed ${timeLabel(report.completed_at)}`
                : ""}
            </p>
            {respondingCount > 0 && (
              <p>
                Port checks complete for {covered} of {respondingCount}{" "}
                responding addresses.
              </p>
            )}
            {awaitingScan && (
              <p>
                {report.phase === "complete"
                  ? "No servers found. Check the addresses and ports in Discovery settings or enter the server URL directly."
                  : "Choose Discover to search the saved addresses, or enter a server URL directly."}
              </p>
            )}
          </>
        )}
        {report.error && <p className="error">{report.error}</p>}
        {loadError && (
          <p role="alert" className="error">
            {loadError}
          </p>
        )}
        {report.warnings?.map((w) => (
          <p className="hint" key={w}>
            {w}
          </p>
        ))}
      </div>
      {!awaitingScan && (
        <div className="network-toolbar">
          <div className="filter-tabs">
            {["Responding", "Model services", "All addresses"].map((value) => (
              <button
                key={value}
                aria-pressed={filter === value}
                className={filter === value ? "selected" : ""}
                onClick={() => {
                  setFilter(value);
                  setPage(0);
                }}
              >
                {value}
              </button>
            ))}
          </div>
          <label className="network-search">
            <Search size={14} />
            <input
              aria-label="Search network"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Find an address or model"
            />
          </label>
        </div>
      )}
      <div className="network-hosts">
        {hosts.map((host) => {
          const open = expanded === host.address;
          const relays = host.services.filter((s) => s.status === "gateway");
          const models = host.services
            .filter((s) => s.status !== "gateway")
            .flatMap((s) => s.models);
          const visibleServices =
            filter === "Model services"
              ? host.services.filter(modelService)
              : host.services;
          return (
            <article className="network-host" key={host.address}>
              <button
                className="host-heading"
                onClick={() => setExpanded(open ? null : host.address)}
                aria-expanded={open}
              >
                <Server size={21} />
                <span>
                  <strong>{host.name || host.address}</strong>
                  <small>
                    {host.name ? host.address + " · " : ""}
                    {host.scope === "router_local"
                      ? "Router-local listeners"
                      : host.status === "up"
                        ? "Responded on network"
                        : "No response to discovery"}
                  </small>
                </span>
                <span className="host-count">
                  {models.length
                    ? `${models.length} model${models.length === 1 ? "" : "s"}`
                    : relays.length
                      ? `${relays.length} relay catalogs`
                      : `${host.ports.length} open ports`}
                  <small>
                    {relays.length && models.length
                      ? `${relays.length} relay catalogs · `
                      : ""}
                    {host.status !== "up"
                      ? "Address checked"
                      : host.scan_complete
                        ? "Port sweep complete"
                        : "Port sweep pending"}
                  </small>
                </span>
                {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
              </button>
              {models.length > 0 && !open && (
                <div className="network-model-preview">
                  {models.map((m, i) => (
                    <span key={m.id + i}>{m.id}</span>
                  ))}
                </div>
              )}
              {open && (
                <div className="host-services">
                  {visibleServices.map((service) => (
                    <div
                      className="network-service"
                      key={service.base_url || service.origin}
                    >
                      <div className="service-heading">
                        <span>
                          <strong>{service.origin}</strong>
                          <small
                            className={
                              service.engine_id ? "network-connected" : ""
                            }
                          >
                            {serviceLabel(service, engines)}
                          </small>
                          {service.base_url && (
                            <small>Observed API base: {service.base_url}</small>
                          )}
                          <small>
                            {service.protocol || "Protocol unconfirmed"} ·{" "}
                            {service.status === "gateway"
                              ? "Relay catalog"
                              : service.status.replaceAll("_", " ")}
                          </small>
                          <small>Checked {timeLabel(service.checked_at)}</small>
                        </span>
                        {!service.engine_id &&
                          [
                            "model_service",
                            "authentication_required",
                            "inspection_required",
                          ].includes(service.status) && (
                            <button onClick={() => onConnect(service)}>
                              <LockKeyhole size={14} />
                              {service.status === "authentication_required"
                                ? "Configure access"
                                : "Connect engine"}
                            </button>
                          )}
                      </div>
                      {service.models.map((model) => (
                        <div className="network-model" key={model.id}>
                          <strong>{model.id}</strong>
                          <span>
                            {model.capabilities.join(" · ")}
                            {!model.capabilities.includes("text") &&
                              " · Inventory only, chat routing unavailable"}
                            {model.available === false
                              ? ` · Unavailable: ${model.availability_reason || "reported by service"}`
                              : ""}
                            {model.loaded === true
                              ? " · Loaded"
                              : model.loaded === false
                                ? " · Available on disk"
                                : ""}
                          </span>
                        </div>
                      ))}
                      {service.detail && <p>{service.detail}</p>}
                    </div>
                  ))}
                  {!host.services.length && (
                    <p className="hint">
                      {host.scan_complete
                        ? "No serving endpoint was identified on the inspected ports."
                        : "This address is responding. Service identification is still in progress."}
                    </p>
                  )}
                  {!!host.filtered_ports && (
                    <p className="hint">
                      The port sweep recorded{" "}
                      {host.filtered_ports.toLocaleString()} inconclusive
                      responses. Fresh service observations are shown above.
                    </p>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
      {(report.total ?? 0) > 25 && (
        <nav className="network-pagination" aria-label="Network pages">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span>
            Addresses {page * 25 + 1} to{" "}
            {Math.min((page + 1) * 25, report.total ?? 0)} of {report.total}
          </span>
          <button
            disabled={(page + 1) * 25 >= (report.total ?? 0)}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
      {!awaitingScan && !hosts.length && (
        <p className="hint">
          {running
            ? "Addresses and serving endpoints appear as the sweep progresses."
            : "No addresses match this view. Try All addresses or clear the search."}
        </p>
      )}
    </section>
  );
}
