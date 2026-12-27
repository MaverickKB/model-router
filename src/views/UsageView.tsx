import { useState } from "react";
import { plural } from "../components";
import { currentRequests } from "../request-status";
import "./usage.css";
import type {
  AccountSummary,
  AccountUsageReport,
  CallerUsageDetail,
  ModelUsageEntry,
  Job,
  UsageSummary,
} from "../types";

type Period = keyof UsageSummary["totals"];
const RANGE_LABELS: [Period, string][] = [
  ["day", "Today"],
  ["week", "7 days"],
  ["month", "30 days"],
  ["all_time", "All time"],
];

export function UsageView({
  summary,
  events = [],
  accounts,
  error,
}: {
  summary: UsageSummary | null;
  events?: Job[];
  accounts: AccountSummary[];
  error: string;
}) {
  const [period, setPeriod] = useState<Period>("day");
  return (
    <section className="usage-page">
      <div className="section-heading">
        <div>
          <h1>Usage</h1>
          <p>Choose a period for tokens, costs and caller activity.</p>
        </div>
        <div className="usage-periods" role="group" aria-label="Usage period">
          {RANGE_LABELS.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={key === period}
              onClick={() => setPeriod(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error} {summary && "Showing the last available report."}
        </p>
      )}
      {!summary ? (
        !error && <p className="hint">Reading usage…</p>
      ) : (
        <>
          <PeriodSummary period={period} summary={summary} />
          <TrafficSnapshot events={events} />
          {summary.services && summary.services.length > 0 && (
            <section aria-labelledby="usage-services-heading">
              <h2 id="usage-services-heading">Administrative services</h2>
              <p className="hint">
                Each service tracks its own key across devices. These requests
                are already counted in the totals above.
              </p>
              <table className="usage-table">
                <thead>
                  <tr>
                    <th>Service</th>
                    <th>Tokens</th>
                    <th>Requests</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.services.map((service) => (
                    <tr key={service.id}>
                      <td>
                        <strong>{service.name}</strong>
                      </td>
                      <td data-label="Tokens">
                        {count(service[period].total_tokens)}
                      </td>
                      <td data-label="Requests">
                        {count(service[period].requests)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          <CallerTable callers={summary.callers} period={period} />
          <ModelTable models={summary.models} period={period} />
          <AccountTable accounts={accounts} />
        </>
      )}
    </section>
  );
}

function utcTime(seconds: number) {
  const iso = new Date(seconds * 1000).toISOString();
  return iso.slice(0, 10) + " " + iso.slice(11, 19);
}

function periodStart(period: Period, summary: UsageSummary) {
  if (period === "all_time") return summary.accounting_since;
  const day = 86400;
  const today = Math.floor(summary.generated_at / day) * day;
  if (period === "week") return today - 6 * day;
  if (period === "month") return today - 29 * day;
  return today;
}

function PeriodSummary({
  period,
  summary,
}: {
  period: Period;
  summary: UsageSummary;
}) {
  const totals = summary.totals[period];
  const start = periodStart(period, summary);
  const modelPeriod = period === "all_time" ? "month" : period;
  let unpriced = 0;
  for (const model of summary.models) {
    if (model.priced === false) unpriced += model[modelPeriod].total_tokens;
  }
  return (
    <>
      <p className="usage-dates">
        {start === null ? "No usage recorded as of " : utcTime(start) + " to "}
        {utcTime(summary.generated_at)} UTC
      </p>
      <div className="usage-cards">
        <div className="usage-card">
          <span>Tokens</span>
          <strong>{tokenLabel(totals.total_tokens)}</strong>
          <small>
            {count(totals.total_tokens)} total, including{" "}
            {count(totals.estimated_tokens)} estimated
          </small>
        </div>
        <div className="usage-card">
          <span>Requests using tokens</span>
          <strong>{count(totals.requests)}</strong>
          <small>Includes partial replies and console tests</small>
        </div>
        <div className="usage-card">
          <span>Est. charge{period === "all_time" && " (30 days)"}</span>
          <strong>
            {money(summary.charge[modelPeriod], summary.currency)}
          </strong>
          {summary.currency ? (
            <small>{count(unpriced)} tokens without a matching price</small>
          ) : (
            <small>No prices are set. Add them in Settings › Billing.</small>
          )}
        </div>
      </div>
      {period === "all_time" && (
        <p className="hint">
          The router keeps lifetime caller totals. Models and estimated charges
          cover the last 30 UTC days.
        </p>
      )}
    </>
  );
}

function TrafficSnapshot({ events }: { events: Job[] }) {
  const recent = currentRequests(events);
  if (!recent.length) return null;
  let completed = 0;
  let tests = 0;
  for (const event of recent) {
    if (event.caller?.identity_basis === "operator_test") tests++;
    const usage = event.usage;
    if (
      event.status === "completed" &&
      usage &&
      usage.prompt_tokens + usage.completion_tokens > 0
    )
      completed++;
  }
  return (
    <div className="usage-snapshot">
      <strong>Recent Traffic snapshot</strong>
      <span>
        {plural(recent.length, "attempt")} · {count(completed)} completed with
        tokens · {plural(tests, "console test")}
      </span>
      <small>
        These are the latest visible requests, including denials and work in
        progress. The period above counts only requests that used tokens.
      </small>
    </div>
  );
}

function CallerTable({
  callers,
  period,
}: {
  callers: CallerUsageDetail[];
  period: Period;
}) {
  const visible = callers.filter((caller) => caller[period].requests > 0);
  const chargePeriod = period === "all_time" ? "month" : period;
  return (
    <section aria-labelledby="usage-callers-heading">
      <h2 id="usage-callers-heading">Callers</h2>
      <p className="hint">
        A name can group several addresses. Console tests appear separately.
        Older host totals may include tests.
      </p>
      {visible.length ? (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Caller</th>
              <th>Tokens</th>
              <th>Requests</th>
              <th>Est. charge{period === "all_time" && " (30 days)"}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((caller) => (
              <tr key={caller.id}>
                <td>
                  <strong>{caller.name}</strong>
                  <small>{basisLabel(caller.basis)}</small>
                  {caller.addresses.length > 0 && (
                    <small>{caller.addresses.join(", ")}</small>
                  )}
                  {caller.logins.length > 0 && (
                    <small>{caller.logins.join(", ")}</small>
                  )}
                  {caller.account_ranges && (
                    <small>
                      Through account keys and devices:{" "}
                      {count(caller.account_ranges[period].total_tokens)} tokens
                    </small>
                  )}
                </td>
                <td data-label="Tokens">
                  {count(caller[period].total_tokens)}
                </td>
                <td data-label="Requests">{count(caller[period].requests)}</td>
                <td
                  data-label={
                    period === "all_time"
                      ? "Est. charge (30 days)"
                      : "Est. charge"
                  }
                >
                  {money(caller.charge[chargePeriod], caller.charge.currency)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">No callers used tokens during this period.</p>
      )}
    </section>
  );
}

function ModelTable({
  models,
  period,
}: {
  models: ModelUsageEntry[];
  period: Period;
}) {
  const modelPeriod = period === "all_time" ? "month" : period;
  const visible = models.filter((model) => model[modelPeriod].requests > 0);
  return (
    <section aria-labelledby="usage-models-heading">
      <h2 id="usage-models-heading">
        Models{period === "all_time" && " (30 days)"}
      </h2>
      <p className="hint">
        The model that handled each request determines its price.
      </p>
      {visible.length ? (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Tokens</th>
              <th>Requests</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((model) => (
              <tr key={model.model}>
                <td>
                  <strong>{model.model}</strong>
                  {model.priced !== undefined && (
                    <small>{model.priced ? "Priced" : "No price set"}</small>
                  )}
                </td>
                <td data-label="Tokens">
                  {count(model[modelPeriod].total_tokens)}
                </td>
                <td data-label="Requests">
                  {count(model[modelPeriod].requests)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">No model usage recorded for this period.</p>
      )}
    </section>
  );
}

function AccountTable({ accounts }: { accounts: AccountSummary[] }) {
  return (
    <section aria-labelledby="usage-accounts-heading">
      <h2 id="usage-accounts-heading">Accounts</h2>
      <p className="hint">
        Current limits follow each account’s own reset schedule, independent of
        the selected period. Manage them in Settings › Accounts.
      </p>
      {accounts.length ? (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Account</th>
              <th>Status</th>
              <th>Window used</th>
              <th>Concurrency</th>
              <th>Keys</th>
              <th>Devices</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.id}>
                <td>
                  <strong>{account.name}</strong>
                  <small>{account.username}</small>
                </td>
                <td data-label="Status">{account.status}</td>
                <td data-label="Window used">{windowUsedLabel(account)}</td>
                <td data-label="Concurrency">{concurrencyLabel(account)}</td>
                <td data-label="Keys">{count(account.key_count)}</td>
                <td data-label="Devices">{count(account.device_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">
          No accounts yet. Use Settings › Accounts to create one.
        </p>
      )}
    </section>
  );
}

export function AccountUsagePanel({ usage }: { usage: AccountUsageReport }) {
  return (
    <div className="account-usage-panel">
      <h3>Usage history</h3>
      <p>
        Days begin at midnight UTC. Key history, model history and charges cover
        up to 30 days.
      </p>
      <table className="usage-table">
        <thead>
          <tr>
            <th>Window</th>
            <th>Prompt</th>
            <th>Completion</th>
            <th>Estimated</th>
            <th>Total</th>
            <th>Requests</th>
            <th>Est. charge</th>
          </tr>
        </thead>
        <tbody>
          {RANGE_LABELS.map(([key, label]) => {
            const totals = usage.ranges[key];
            return (
              <tr key={key}>
                <td>{label}</td>
                <td data-label="Prompt">{count(totals.prompt_tokens)}</td>
                <td data-label="Completion">
                  {count(totals.completion_tokens)}
                </td>
                <td data-label="Estimated">{count(totals.estimated_tokens)}</td>
                <td data-label="Total">{tokenLabel(totals.total_tokens)}</td>
                <td data-label="Requests">{count(totals.requests)}</td>
                <td data-label="Est. charge">
                  {key === "all_time"
                    ? "See 30 days"
                    : money(usage.charge[key], usage.charge.currency)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {usage.keys.length > 0 && (
        <>
          <h4>Per API key</h4>
          <table className="usage-table">
            <thead>
              <tr>
                <th>Key</th>
                <th>Today</th>
                <th>30 days</th>
              </tr>
            </thead>
            <tbody>
              {usage.keys.map((key) => (
                <tr key={key.key_id}>
                  <td>{key.name}</td>
                  <td data-label="Today">
                    {tokenLabel(key.ranges.day.total_tokens)}
                  </td>
                  <td data-label="30 days">
                    {tokenLabel(key.ranges.month.total_tokens)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {usage.models.length > 0 && (
        <>
          <h4>Per model</h4>
          <table className="usage-table">
            <thead>
              <tr>
                <th>Model</th>
                <th>30 days</th>
              </tr>
            </thead>
            <tbody>
              {usage.models.map((model) => (
                <tr key={model.model}>
                  <td>{model.model}</td>
                  <td data-label="30 days">
                    {tokenLabel(model.month.total_tokens)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

export function tokenLabel(value: number): string {
  if (value >= 1_000_000_000) {
    return (value / 1_000_000_000).toFixed(2) + "B";
  }
  if (value >= 1_000_000) {
    return (value / 1_000_000).toFixed(2) + "M";
  }
  if (value >= 1_000) {
    return (value / 1_000).toFixed(1) + "k";
  }
  return String(value);
}

export function count(value: number): string {
  return value.toLocaleString("en-US");
}

export function money(value: number, currency: string): string {
  if (!currency) return "No price";
  if (value > 0 && value < 0.0001) return currency + " " + value.toFixed(6);
  return currency + " " + value.toFixed(4);
}

function basisLabel(basis: CallerUsageDetail["basis"]): string {
  if (basis === "console") return "Operator policy previews";
  if (basis === "account") return "User account";
  if (basis === "named") return "Named by operator";
  if (basis === "hostname") return "Reported hostname";
  if (basis === "login") return "Tailnet login";
  return "Unnamed source";
}

function windowUsedLabel(account: AccountSummary): string {
  const usage = account.usage;
  if (!usage) return "No level";
  if (usage.max_tokens === null) {
    return count(usage.used) + " tokens · unlimited";
  }
  return count(usage.used) + " / " + count(usage.max_tokens);
}

function concurrencyLabel(account: AccountSummary): string {
  const usage = account.usage;
  if (!usage) return "No level";
  if (usage.max_concurrency === null)
    return count(usage.active_requests) + " active · unlimited";
  return count(usage.active_requests) + " / " + count(usage.max_concurrency);
}
