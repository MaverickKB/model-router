import {
  groupCallerSources,
  sourceKey,
  type CallerSource,
} from "../caller-sources";
import { sourceFriendlyName } from "../source-display";
import type { CallerRoute, Job, ObservedCaller, RouteMap } from "../types";

export type SourceAccess = {
  state: "ready" | "mixed" | "blocked" | "unknown";
  allowed: number;
  total: number;
  edges: CallerRoute[];
  policies: string[];
};

/** Summarize connection decisions without sharing their permissions. */
export function sourceRouteAccess(
  source: CallerSource,
  routeId: string,
  topology: RouteMap | undefined,
  engineId?: string,
  tier?: "primary" | "fallback",
): SourceAccess {
  const decisions = new Map(
    (topology?.caller_routes || [])
      .filter((edge) => edge.route_id === routeId)
      .map((edge) => [edge.caller_id, edge]),
  );
  const edges = source.callers.flatMap((caller) => {
    const edge = decisions.get(caller.id);
    return edge ? [edge] : [];
  });
  const total = source.callers.length;
  const allowed = edges.filter((edge) =>
    engineId && tier
      ? edge.ready_paths?.some(
          (path) => path.engine_id === engineId && path.tier === tier,
        )
      : engineId
        ? edge.ready_engines.includes(engineId)
        : edge.ready_engines.length > 0,
  ).length;
  const complete =
    total > 0 &&
    edges.length === total &&
    (!tier || edges.every((edge) => edge.ready_paths !== undefined));
  return {
    state:
      allowed === total && complete
        ? "ready"
        : allowed > 0
          ? "mixed"
          : complete
            ? "blocked"
            : "unknown",
    allowed,
    total,
    edges,
    policies: [
      ...new Set(
        edges.flatMap((edge) => (edge.policy_id ? [edge.policy_id] : [])),
      ),
    ],
  };
}

function hostName(source: CallerSource) {
  const name = sourceFriendlyName(source.callers[0]);
  if (name) return name;
  if (source.address === "127.0.0.1" || source.address === "::1") {
    return "Router host";
  }
  return source.address || "Source address unavailable";
}

export function routeSources(callers: ObservedCaller[], active: Job[]) {
  // Observations supply hosts and access history. Only each request's
  // caller identifies what is running on that host.
  const observations = [...callers];
  const known = new Set(callers.map(sourceKey));
  const requests = new Map<string, Job[]>();
  for (const job of active) {
    if (!job.caller) continue;
    const key = sourceKey(job.caller);
    const jobs = requests.get(key) || [];
    jobs.push(job);
    requests.set(key, jobs);
    // An in-flight call can predate or outlive its retained observation.
    if (!known.has(key)) {
      observations.push(job.caller);
      known.add(key);
    }
  }

  const sources = groupCallerSources(observations);
  const cards = sources.map((source) => ({
    ...source,
    displayName: hostName(source),
    jobs: requests.get(source.key) || [],
  }));
  // Running work comes before pending work, then idle sources by last seen.
  function priority(card: { jobs: Job[] }) {
    if (card.jobs.some((job) => job.status === "running")) return 2;
    if (card.jobs.length) return 1;
    return 0;
  }
  return cards.sort((a, b) => priority(b) - priority(a));
}
