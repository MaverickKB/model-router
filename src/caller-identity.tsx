import { workloadLabel } from "./workload";
import { sourceFriendlyName, sourceAgentLabel } from "./source-display";
import { Fragment } from "react";
import type { ObservedCaller, Client } from "./types";
import { timeLabel } from "./components";

const QUALITY_LABELS = {
  policy_key: "Policy key",
  self_reported: "Self-reported label",
  runtime_hints: "Client runtime metadata",
  transport_only: "Transport evidence only",
} as const;

const HINT_LABELS: Record<string, string> = {
  client_version: "Client version",
  openai_client_user_agent: "OpenAI client user-agent",
  stainless_lang: "SDK language",
  stainless_package_version: "SDK package version",
  stainless_runtime: "Runtime",
  stainless_runtime_version: "Runtime version",
  stainless_os: "Operating system",
  stainless_arch: "Architecture",
};

function peer(caller: ObservedCaller) {
  return caller.source_port == null
    ? caller.source_address
    : `${caller.source_address}:${caller.source_port}`;
}

function parsedSoftware(software: string) {
  const match = software.match(
    /(?:^|\s)(python-requests|Python-urllib|openai-python|OpenAI\/Python|AsyncOpenAI\/Python|node-fetch|go-http-client|curl|httpx|axios)(?:\/(\S+))?/i,
  );
  if (!match) return null;
  const raw = match[1].toLowerCase();
  if (
    raw === "openai/python" ||
    raw === "asyncopenai/python" ||
    raw === "openai-python"
  ) {
    return { family: "OpenAI Python", version: match[2] || "" };
  }
  const family =
    raw === "python-requests"
      ? "Python requests"
      : raw === "python-urllib"
        ? "Python urllib"
        : raw === "httpx"
          ? "HTTPX"
          : raw === "axios"
            ? "Axios"
            : raw === "node-fetch"
              ? "Node fetch"
              : raw === "go-http-client"
                ? "Go HTTP client"
                : "curl";
  return { family, version: match[2] || "" };
}

export function callerClientLabel(caller: ObservedCaller) {
  if (caller.client_family && caller.client_version) {
    return `${caller.client_family} ${caller.client_version}`;
  }
  if (caller.client_family) return caller.client_family;
  const parsed = parsedSoftware(caller.software);
  if (parsed?.version) return `${parsed.family} ${parsed.version}`;
  return parsed?.family || caller.software || "No client metadata";
}

export function callerDisplayName(
  caller: ObservedCaller,
  clients: Client[] = [],
) {
  if (caller.workload) return workloadLabel(caller);
  // Older records may have only the account and key.
  if (
    (caller.identity_basis === "operator_test" ||
      caller.identity_quality === "policy_key" ||
      Boolean(caller.account_id)) &&
    caller.name
  )
    return caller.name;
  if (caller.reported_name) return caller.reported_name;
  return (
    sourceFriendlyName(caller, clients) ||
    caller.source_address ||
    "Source address unavailable"
  );
}

export function callerSummary(caller: ObservedCaller) {
  return `${peer(caller)} · ${callerClientLabel(caller)}`;
}

export function identityExplanation(caller: ObservedCaller) {
  switch (caller.identity_basis) {
    case "api_key":
      return "A configured caller key selected this permission policy. The policy name is operator-assigned; the client metadata below is observed evidence.";
    case "account_key":
      return "Identified by a key the account holder created in the portal. Permissions come from the account's level.";
    case "registered_device":
      return "Matched by a pre-registered device address without a key — the less-secure dev-mode path enabled in Settings › Accounts.";
    case "source_network":
      return "The direct source address matched a configured policy. Any application name below is self-reported and does not grant access.";
    case "shared_access":
      return "No caller key was supplied. The direct connection and client metadata are recorded, while any application label is self-reported.";
    case "unassigned":
      return "The supplied credentials did not identify a named permission policy. Route settings determine access; this identity state alone does not mean a request was refused.";
    default:
      return "This connection was created by a route test in the operator console.";
  }
}

export function WorkloadDetails({ caller }: { caller: ObservedCaller }) {
  if (caller.identity_basis === "operator_test") return null;
  const work = caller.workload;
  if (!work && !caller.reported_name) {
    return <p className="hint">Unknown agent. No caller label or process evidence recorded.</p>;
  }
  const fields = [
    ["Reported app", caller.reported_name],
    ["Reported profile", work?.profile],
    ["Reported platform", work?.platform],
    ["Reported job", work?.job_name],
    ["Reported job ID", work?.job_id],
    ["Reported session", work?.session_id],
    ["Reported conversation", work?.conversation_id],
    ["Reported PID", work?.pid],
    ["Observed service", work?.service],
    ["Observed process", work?.process],
    ["Observed PID", work?.observed_pid],
  ];
  return (
    <dl className="workload-details">
      {fields.map(([label, value]) => {
        if (!value) return null;
        return (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd><code>{value}</code></dd>
          </Fragment>
        );
      })}
    </dl>
  );
}

export function CallerIdentity({
  caller,
  policy,
  showHeading = true,
}: {
  caller: ObservedCaller;
  policy?: Client;
  showHeading?: boolean;
}) {
  const quality = caller.identity_quality || "transport_only";
  const hints = Object.entries(caller.identity_hints || {}).filter(
    ([key, value]) =>
      Boolean(value) && Object.hasOwn(HINT_LABELS, key),
  );
  return (
    <section
      className="caller-identity"
      aria-label={`Connection details for ${callerDisplayName(caller)}`}
    >
      {showHeading && <h3>{callerDisplayName(caller)}</h3>}
      <p>{identityExplanation(caller)}</p>
      {caller.workload && <WorkloadDetails caller={caller} />}
      <dl>
        <dt>Last observed identity</dt>
        <dd>
          {QUALITY_LABELS[quality]} · {caller.identity_basis}
        </dd>
        <dt>Direct peer</dt>
        <dd>{peer(caller)}</dd>
        <dt>Client library</dt>
        <dd>{callerClientLabel(caller)}</dd>
        {caller.client_runtime && (
          <>
            <dt>Runtime</dt>
            <dd>{caller.client_runtime}</dd>
          </>
        )}
        {caller.client_os && (
          <>
            <dt>Operating system</dt>
            <dd>{caller.client_os}</dd>
          </>
        )}
        {caller.client_arch && (
          <>
            <dt>Architecture</dt>
            <dd>{caller.client_arch}</dd>
          </>
        )}
        {!caller.workload && caller.reported_name && (
          <>
            <dt>Reported name</dt>
            <dd>
              {caller.reported_name}
              {caller.reported_name_source
                ? ` · ${caller.reported_name_source}`
                : ""}
            </dd>
          </>
        )}
        {caller.account_id && <><dt>Account</dt><dd>{caller.name}</dd></>}
        <dt>Policy identified by the request</dt>
        <dd>
          {caller.account_id
            ? "User account (Settings › Accounts)"
            : policy?.name || "No named policy identified by the request"}
        </dd>
        <dt>Requests observed</dt>
        <dd>{caller.request_count ?? 1}</dd>
        <dt>First seen</dt>
        <dd>{timeLabel(caller.first_seen ?? caller.last_seen)}</dd>
        <dt>Last request</dt>
        <dd>
          {caller.last_method || "Unknown method"} {caller.last_path}
          <br />
          {timeLabel(caller.last_seen)}
        </dd>
        <dt>User-agent</dt>
        <dd>{caller.software || "Not supplied"}</dd>
        {caller.recent_source_ports &&
          caller.recent_source_ports.length > 1 && (
            <>
              <dt>Recent source ports</dt>
              <dd>{caller.recent_source_ports.join(", ")}</dd>
            </>
          )}
      </dl>
      {hints.length > 0 && (
        <div className="identity-hints">
          <h4>Client-reported hints</h4>
          <dl>
            {hints.map(([key, value]) => (
              <Fragment key={key}>
                <dt>{HINT_LABELS[key] || key}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      )}
      <p className="hint">
        A Python or HTTP library identifies the transport, not the person or
        agent using it. Application labels and client metadata are self-reported
        and do not grant access.
      </p>
    </section>
  );
}

export function PermissionPolicyIdentity({
  policy,
  callers,
}: {
  policy: Client;
  callers: ObservedCaller[];
}) {
  return (
    <section
      className="caller-identity"
      aria-label={`Permission policy details for ${policy.name}`}
    >
      <h3>{policy.name}</h3>
      <p>
        Permission policy ·{" "}
        {policy.kind ? `kind: ${policy.kind}` : "kind not set"}. This is the
        identity used for routing decisions, not a claim that an individual
        agent is connected.
      </p>
      <dl>
        <dt>Allowed routes</dt>
        <dd>
          {policy.route_names.length
            ? policy.route_names.join(", ")
            : "No routes"}
        </dd>
        <dt>Observed connections</dt>
        <dd>{callers.length}</dd>
      </dl>
      {callers.map((caller) => (
        <CallerIdentity key={caller.id} caller={caller} policy={policy} />
      ))}
      {!callers.length && (
        <p className="hint">
          No client connection has been observed for this policy yet.
        </p>
      )}
    </section>
  );
}

export function sourceEvidenceLabel(callers: ObservedCaller[]): string {
  const labels = new Set<string>();
  if (!sourceAgentLabel(callers)) labels.add("No agent identity reported");
  for (const caller of callers) {
    if (caller.client_family) labels.add(caller.client_family);
    if (caller.workload?.observed_pid) labels.add("Observed process");
    if (caller.workload && caller.identity_quality === "transport_only") continue;
    labels.add(QUALITY_LABELS[caller.identity_quality || "transport_only"]);
  }
  return [...labels].join(" · ");
}
