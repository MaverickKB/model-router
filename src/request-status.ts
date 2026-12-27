import type { Job } from "./types";

const activeStatuses = ["running", "waiting", "recovering", "routing"];

export function isRequestActive(status: string): boolean {
  return activeStatuses.includes(status);
}

// The live snapshot comes first. Never count an older copy of a closed request.
export function currentRequests(events: Job[]): Job[] {
  const seen = new Set<string>();
  const requests: Job[] = [];
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    requests.push(event);
  }
  return requests;
}

export function activeLabels(requests: Job[]): string[] {
  const labels: string[] = [];
  for (const status of activeStatuses) {
    const count = requests.filter((request) => request.status === status).length;
    if (count > 0) labels.push(`${count} ${status}`);
  }
  return labels;
}
