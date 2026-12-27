import type { ObservedCaller } from "./types";

// Names in a policy or an account say who may use the router. Only evidence
// from this specific request can tell us what initiated it.
export function agentName(caller: ObservedCaller): string {
  if (caller.identity_basis === "operator_test") return caller.name;
  const work = caller.workload;
  const job = work?.job_name || work?.job_id;
  const app = caller.reported_name;
  const profile = work?.profile;
  if (job) return profile ? `${job} · ${profile}` : job;
  if (app && profile) return `${app} · ${profile}`;
  return profile || app || work?.service || "";
}

export function workloadDetails(
  caller: ObservedCaller,
  session: "short" | "full" | "omit" = "short",
): string {
  const work = caller.workload;
  const name = agentName(caller);
  if (!work || caller.identity_basis === "operator_test") return "";
  const parts = [];
  if (work.platform) parts.push(work.platform);
  const id = work.session_id || work.conversation_id;
  if (id && session !== "omit") {
    const suffix =
      session === "short" && id.length > 10 ? "…" + id.slice(-8) : id;
    parts.push(work.session_id ? suffix : "Conversation " + suffix);
  } else if (!work.job_id && !work.job_name && !work.service) {
    if (!name && work.process) parts.push(work.process);
    const pid = work.observed_pid || work.pid;
    if (pid) parts.push("PID " + pid);
  }
  return parts.join(" · ");
}

export function workloadLabel(
  caller: ObservedCaller,
  session: "short" | "full" | "omit" = "short",
): string {
  const name = agentName(caller) || "Unknown agent";
  const details = workloadDetails(caller, session);
  return details ? name + " · " + details : name;
}
