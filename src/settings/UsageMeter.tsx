import { availableTokens, resetTime } from "../budget";
import type { AccountUsage } from "../types";

// Current-window token usage against the level's budget; counts only.
export function UsageMeter({ usage }: { usage: AccountUsage | null }) {
  if (!usage)
    return <span className="usage-meter">Level unavailable · no usage</span>;
  const max = usage.max_tokens;
  const available = availableTokens(usage);
  const share = max ? Math.min(usage.used / max, 1) : 0;
  return (
    <span className="usage-meter">
      {max
        ? `${usage.used.toLocaleString()} of ${max.toLocaleString()} tokens`
        : `${usage.used.toLocaleString()} tokens this window · no budget`}
      {available !== null && (
        <>
          <br />
          {available.toLocaleString()} available ·{" "}
          {usage.reserved.toLocaleString()} reserved
          <br />
          Resets {resetTime(usage.resets_at)}
        </>
      )}
      {max ? (
        <i>
          <b
            className={usage.used >= max ? "over" : ""}
            style={{ width: `${share * 100}%` }}
          />
        </i>
      ) : null}
    </span>
  );
}

export function concurrencyLabel(usage: AccountUsage | null) {
  if (!usage) return "";
  return usage.max_concurrency === null
    ? `${usage.active_requests} slots in use · unlimited concurrency`
    : `${usage.active_requests} of ${usage.max_concurrency} slots in use`;
}
