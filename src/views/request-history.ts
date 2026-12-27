import { workloadLabel } from "../workload";
import type { Job, ObservedCaller } from "../types";
import { callerSummary } from "../caller-identity";
import { currentRequests, isRequestActive } from "../request-status";

export type RequestHistoryFilter = "All" | "Active" | "Errors";

export interface RequestSourceGroup {
  id: string;
  sourceKey: string | null;
  displayName: string | null;
  address: string | null;
  jobs: Job[];
  total: number;
  counts: {
    active: number;
    error: number;
    cancelled: number;
    completed: number;
    other: number;
  };
  latestFailure: string;
  latestSeen: number;
}

export function isActive(job: Job): boolean {
  return isRequestActive(job.status);
}

export function isError(job: Job): boolean {
  return ["failed", "denied", "unavailable", "limited", "orphaned", "interrupted"].includes(job.status);
}

export function failureReason(job: Job): string {
  if (!isError(job)) return "";
  if (job.status === "orphaned") return "Orphaned request, no live owner";
  if (job.status === "interrupted") return "Request interrupted";
  if (!job.decision) return job.code || "";
  if (job.decision.error) return job.decision.error;
  // Rejected alternatives do not explain what happened to a selected model.
  if (job.model) return "";
  const reasons = new Set<string>();
  for (const item of job.decision.rejections) {
    if (!item.reason) continue;
    if (item.reason === "Engine is draining") reasons.add("Engine paused for new requests");
    else reasons.add(item.reason);
  }
  return [...reasons].join("; ");
}

export function searchText(job: Job): string {
  const caller = job.caller;
  const work = caller?.workload;
  // Select display evidence explicitly; credential or identity-hint values do not
  // belong in search. Policy names are searchable, never grouping identities.
  return [
    caller ? callerSummary(caller) : "",
    caller?.source_label,
    caller?.source_address,
    caller?.software,
    caller?.client_family,
    caller?.client_version,
    caller?.reported_name,
    caller?.name,
    caller ? workloadLabel(caller) : "",
    work?.profile,
    work?.platform,
    work?.session_id,
    work?.conversation_id,
    work?.job_id,
    work?.job_name,
    work?.pid,
    work?.service,
    work?.process,
    work?.observed_pid,
    job.id,
    job.code,
    job.client,
    job.requested,
    job.protocol,
    job.decision?.route,
    job.model,
    job.engine,
    failureReason(job),
    job.status,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export interface CallerActivity {
  key: string;
  label: string;
  active: number;
  total: number;
  caller: ObservedCaller;
}

// Group scheduled runs by job. Interactive requests need the entire session
// identifier, even when two sessions share a profile and a gateway process.
function activityKey(caller: ObservedCaller): string {
  const work = caller.workload;
  const source = caller.source_key || caller.source_address;
  if (caller.identity_basis === "operator_test") return JSON.stringify([source, "test"]);
  const app = [source, caller.reported_name, work?.profile, work?.platform];
  const job = work?.job_id || work?.job_name;
  if (job) return JSON.stringify([...app, "job", job]);
  if (work?.session_id) return JSON.stringify([...app, "session", work.session_id]);
  if (work?.conversation_id) {
    return JSON.stringify([...app, "conversation", work.conversation_id]);
  }
  if (work?.service) return JSON.stringify([...app, "service", work.service]);
  return JSON.stringify([...app, "process", work?.process, work?.observed_pid || work?.pid]);
}

export function callerActivity(jobs: Job[]): CallerActivity[] {
  const groups = new Map<string, CallerActivity>();
  const labels = new Map<string, number>();
  for (const job of jobs) {
    const caller = job.caller;
    if (!caller) continue;
    const key = activityKey(caller);
    let row = groups.get(key);
    if (!row) {
      const scheduled = caller.workload?.job_id || caller.workload?.job_name;
      const label = workloadLabel(caller, scheduled ? "omit" : "short");
      row = { key, label, active: 0, total: 0, caller };
      groups.set(key, row);
      labels.set(label, (labels.get(label) || 0) + 1);
    }
    row.total++;
    if (isActive(job)) row.active++;
  }
  const rows = [...groups.values()];
  for (const row of rows) {
    if (labels.get(row.label) === 1) continue;
    const work = row.caller.workload;
    if (work?.job_id) row.label += " · " + work.job_id;
    else if (work?.session_id || work?.conversation_id) {
      row.label = workloadLabel(row.caller, "full");
    }
    else if (work?.service) row.label += " · " + work.service;
  }
  rows.sort((a, b) => b.active - a.active || b.total - a.total);
  return rows;
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function groupRequestHistory(
  events: Job[],
  filter: RequestHistoryFilter,
  search: string,
  callerKey?: string,
): {
  total: number;
  sources: number;
  missingSource: number;
  matched: number;
  groups: RequestSourceGroup[];
} {
  const requests = currentRequests(events);
  const history = new Map<string | null, Job[]>();
  for (const job of requests) {
    const sourceKey =
      job.caller?.source_key?.trim() || job.caller?.source_address?.trim() || null;
    const jobs = history.get(sourceKey) || [];
    jobs.push(job);
    history.set(sourceKey, jobs);
  }

  const query = search.trim().toLowerCase();
  const groups: RequestSourceGroup[] = [];
  let matched = 0;
  for (const [sourceKey, historyJobs] of history) {
    historyJobs.sort((a, b) => b.ts - a.ts || byId(a, b));
    const counts = {
      active: 0,
      error: 0,
      cancelled: 0,
      completed: 0,
      other: 0,
    };
    for (const job of historyJobs) {
      if (isActive(job)) counts.active++;
      else if (isError(job)) counts.error++;
      else if (job.status === "cancelled") counts.cancelled++;
      else if (job.status === "completed") counts.completed++;
      else counts.other++;
    }
    const jobs = historyJobs.filter(
      (job) =>
        (filter === "All" ||
          (filter === "Active" ? isActive(job) : isError(job))) &&
        (!callerKey || (job.caller && activityKey(job.caller) === callerKey)) &&
        (!query || searchText(job).includes(query)),
    );
    if (!jobs.length) continue;
    const latestError = historyJobs.find(isError);
    const latestCaller = historyJobs[0].caller;
    const address = latestCaller?.source_address?.trim() || null;
    const displayName = latestCaller?.source_label?.trim() || address;
    matched += jobs.length;
    groups.push({
      id: sourceKey === null ? "missing-source" : `source:${sourceKey}`,
      sourceKey,
      displayName,
      address,
      jobs,
      total: historyJobs.length,
      counts,
      latestFailure: latestError
        ? failureReason(latestError) || latestError.status
        : "",
      latestSeen: historyJobs[0].ts,
    });
  }
  // Put machines with live requests first. Keep their order stable as calls arrive.
  groups.sort((a, b) => {
    if (a.counts.active && !b.counts.active) return -1;
    if (b.counts.active && !a.counts.active) return 1;
    if (a.displayName === b.displayName) return 0;
    if (a.displayName === null) return 1;
    if (b.displayName === null) return -1;
    return a.displayName.localeCompare(b.displayName);
  });

  return {
    total: requests.length,
    sources: history.size - (history.has(null) ? 1 : 0),
    missingSource: history.get(null)?.length || 0,
    matched,
    groups,
  };
}
