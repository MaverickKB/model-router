import { availableTokens, windowLabel, resetTime } from "../budget";
import { count } from "./format";
import type { PortalUsage } from "./types";

export function UsageMeter({ usage }: { usage: PortalUsage }) {
  const limit = usage.max_tokens;
  const remaining = availableTokens(usage);
  const full =
    usage.max_concurrency !== null &&
    usage.active_requests >= usage.max_concurrency;
  const reset = resetTime(usage.resets_at);
  return (
    <div className="portal-budget">
      {limit === null || remaining === null ? (
        <div>
          <strong>No token limit</strong>
          <p className="hint">{count(usage.used)} tokens used today (UTC).</p>
        </div>
      ) : (
        <div className="usage-line">
          <strong>{count(remaining)} tokens available</strong>
          <div
            className="usage-bar"
            role="progressbar"
            aria-label="Tokens used in the current window"
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={Math.min(usage.used, limit)}
            aria-valuetext={
              count(usage.used) +
              " used, " +
              count(usage.reserved) +
              " reserved"
            }
          >
            <span
              style={{ width: Math.min(100, (usage.used / limit) * 100) + "%" }}
            />
            <span
              className="reserved"
              style={{
                width: Math.min(100, (usage.reserved / limit) * 100) + "%",
              }}
            />
          </div>
          <p>
            {count(usage.used)} of {count(limit)} tokens · resets {reset}
          </p>
          <p className="hint">
            All keys share this budget for {windowLabel(usage.window_seconds)}.{" "}
            {usage.reserved > 0 && (
              <>
                {count(usage.reserved)} tokens reserved for work in progress.
                The router adjusts this estimate when each request ends.
              </>
            )}
          </p>
          {usage.used >= limit && (
            <p className="budget-warning">
              Budget reached. Wait for the reset before sending another request.
            </p>
          )}
          {usage.used < limit && remaining === 0 && (
            <p className="budget-warning">
              The remaining tokens are reserved. Check again when a request
              finishes.
            </p>
          )}
        </div>
      )}
      <div>
        {usage.max_concurrency === null
          ? count(usage.active_requests) + " active · No concurrency limit"
          : count(usage.active_requests) +
            " of " +
            count(usage.max_concurrency) +
            " slots in use"}
        {full && (
          <p className="budget-warning">
            All request slots are busy. Wait for a request to finish.
          </p>
        )}
      </div>
    </div>
  );
}
