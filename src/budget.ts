import type { AccountUsage } from "./types";

export function availableTokens(usage: AccountUsage) {
  if (usage.max_tokens === null) return null;
  return Math.max(0, usage.max_tokens - usage.used - usage.reserved);
}

export function windowLabel(seconds: number) {
  if (seconds % 86400 === 0)
    return seconds === 86400 ? "1 day" : seconds / 86400 + " days";
  if (seconds % 3600 === 0)
    return seconds === 3600 ? "1 hour" : seconds / 3600 + " hours";
  if (seconds % 60 === 0)
    return seconds === 60 ? "1 minute" : seconds / 60 + " minutes";
  return seconds.toLocaleString() + " seconds";
}

export function resetTime(seconds: number) {
  return new Date(seconds * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
}
