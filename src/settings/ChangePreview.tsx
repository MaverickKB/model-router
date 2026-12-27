import { sameRecord } from "../editor-state";
import type { Config, Discovery, Security } from "../types";

const discoveryLabels: Record<keyof Discovery, string> = {
  enabled: "Automatic discovery",
  targets: "Servers or networks",
  port_range: "TCP ports",
  scanner: "Scanner",
  inspect_all_open_ports: "HTTP on every open port",
  http_ports: "Approved HTTP ports",
  include_loopback: "Local listeners",
  max_addresses: "Maximum addresses",
  network_interval_seconds: "Sweep interval (seconds)",
  packets_per_second: "Packets per second",
  interval_seconds: "Registration interval (seconds)",
  refresh_seconds: "Catalog refresh (seconds)",
  stale_seconds: "Observation expiry (seconds)",
  auto_register: "Automatic registration",
  mdns: "Network announcements",
  caller_retention_days: "Caller history (days)",
  caller_row_limit: "Caller records",
  ignored_urls: "Excluded addresses",
};

const accessLabels: Record<keyof Security, string> = {
  operator_auth_enabled: "Operator sign-in",
  operator_networks: "Trusted networks",
  anonymous_client_id: "Default policy without a key",
  session_hours: "Session length (hours)",
  client_auth_enabled: "Legacy caller setting",
};

function describe(value: unknown) {
  if (Array.isArray(value)) return value.join(", ") || "None";
  if (typeof value === "boolean") return value ? "On" : "Off";
  return String(value || "None");
}

function changes<T extends object>(
  before: T,
  after: T,
  labels: Record<keyof T, string>,
) {
  const rows = [];
  for (const field in labels) {
    if (sameRecord(before[field], after[field])) continue;
    rows.push(
      <li key={field}>
        <strong>{labels[field]}</strong> from {describe(before[field])} to{" "}
        {describe(after[field])}
      </li>,
    );
  }
  return rows;
}

export function DiscoveryPreview({
  saved,
  draft,
}: {
  saved: Discovery;
  draft: Discovery;
}) {
  return (
    <div className="change-preview" role="status">
      <strong>After saving</strong>
      <ul>{changes(saved, draft, discoveryLabels)}</ul>
      <p>
        {draft.enabled
          ? "Automatic searches use this scope."
          : "Run Discover from Network to search manually."}{" "}
        {draft.auto_register
          ? "Recognized engines can receive requests automatically."
          : "Review new engines before connecting them."}
      </p>
    </div>
  );
}

function policyName(config: Config, id: string | null) {
  if (!id) return null;
  const policy = config.clients.find((client) => client.id === id);
  if (!policy?.enabled) return "Disabled policy";
  return policy.name;
}

export function sharingDescription(config: Config, id: string | null) {
  const policy = config.clients.find((client) => client.id === id);
  if (!policy?.enabled)
    return "Apps without a key need a matching source or registered device to use a route.";
  const sources = policy.source_networks.join(", ") || "any address";
  const routes = policy.route_names.join(", ") || "none";
  const cloud = policy.allow_cloud
    ? "Cloud use is allowed."
    : "Local engines only.";
  const direct = policy.allow_direct_models
    ? " Direct model access is allowed."
    : "";
  return `Apps without a key from ${sources} can use “${policy.name}” unless a more specific rule applies. Route patterns: ${routes}. Routes requiring keys still require them. ${cloud}${direct}`;
}

export function AccessPreview({
  config,
  saved,
  draft,
}: {
  config: Config;
  saved: Security;
  draft: Security;
}) {
  function humanize(value: Security) {
    return {
      ...value,
      anonymous_client_id: policyName(config, value.anonymous_client_id),
    };
  }
  return (
    <div className="change-preview" role="status">
      <strong>After saving</strong>
      <ul>{changes(humanize(saved), humanize(draft), accessLabels)}</ul>
      {draft.operator_auth_enabled && !saved.operator_auth_enabled && (
        <p>Keep your operator key handy for the next sign-in.</p>
      )}
      {draft.anonymous_client_id !== saved.anonymous_client_id && (
        <p>{sharingDescription(config, draft.anonymous_client_id)}</p>
      )}
    </div>
  );
}
