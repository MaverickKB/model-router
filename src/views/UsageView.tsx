import type {
  AccountSummary,
  AccountUsageReport,
  CallerUsageDetail,
  ModelUsageEntry,
  UsageCharge,
  UsageSummary,
} from "../types";

const RANGE_LABELS: [keyof UsageSummary["totals"], string][] = [
  ["day", "Today"],
  ["week", "7 days"],
  ["month", "30 days"],
  ["all_time", "All time"],
];

export function UsageView({
  summary,
  accounts,
  error,
}: {
  summary: UsageSummary | null;
  accounts: AccountSummary[];
  error: string;
}) {
  return (
    <section className="usage-page">
      <div className="section-heading">
        <div>
          <h1>Usage</h1>
          <p>
            Tokens recorded per caller, per model and per account. Counting is
            always on and never blocks a request. Estimated charges use the
            prices set in Settings › Billing.
          </p>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!summary ? (
        <p className="hint">Reading usage…</p>
      ) : (
        <>
          <RangeCards summary={summary} />
          <PricingNote summary={summary} />
          <CallerTable callers={summary.callers} />
          <ModelTable models={summary.models} currency={summary.currency} />
          <AccountTable accounts={accounts} />
        </>
      )}
    </section>
  );
}

function RangeCards({ summary }: { summary: UsageSummary }) {
  const cards = [];
  for (const [key, label] of RANGE_LABELS) {
    const totals = summary.totals[key];
    const charge = summary.charge[key];
    cards.push(
      <div className="usage-card" key={key}>
        <span>{label}</span>
        <strong>{tokenLabel(totals.total_tokens)}</strong>
        <small>{count(totals.requests)} requests</small>
        <small>{money(charge, summary.currency)}</small>
      </div>,
    );
  }
  return <div className="usage-cards">{cards}</div>;
}

function PricingNote({ summary }: { summary: UsageSummary }) {
  const charge = summary.charge;
  if (summary.currency === "") {
    return (
      <p className="hint">
        No prices are set, so only token counts are shown. Add a model price in
        Settings › Billing to see estimated charges.
      </p>
    );
  }
  return (
    <p className="hint">
      Estimated charge in {summary.currency}: {money(charge.all_time, summary.currency)}{" "}
      all time, {money(charge.day, summary.currency)} today.{" "}
      {count(charge.unpriced_tokens)} tokens have no matching price and are not
      charged.
    </p>
  );
}

function CallerTable({ callers }: { callers: CallerUsageDetail[] }) {
  return (
    <section aria-labelledby="usage-callers-heading">
      <h2 id="usage-callers-heading">Callers</h2>
      <p className="hint">
        One row per caller identity, not per address. An account is one row, a
        named machine is one row even when it appears from several addresses,
        and a tailnet login groups one person's unnamed devices. Name a caller
        in the Callers tab to give it a row here.
      </p>
      {callers.length ? (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Caller</th>
              <th>Today</th>
              <th>7 days</th>
              <th>30 days</th>
              <th>All time</th>
              <th>Requests</th>
              <th>Est. charge</th>
            </tr>
          </thead>
          <tbody>
            {callers.map((caller) => (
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
                      Through its keys and devices:{" "}
                      {tokenLabel(caller.account_ranges.day.total_tokens)} today
                    </small>
                  )}
                </td>
                <td>{tokenLabel(caller.day.total_tokens)}</td>
                <td>{tokenLabel(caller.week.total_tokens)}</td>
                <td>{tokenLabel(caller.month.total_tokens)}</td>
                <td>{tokenLabel(caller.all_time.total_tokens)}</td>
                <td>{count(caller.all_time.requests)}</td>
                <td>{chargeLabel(caller.charge)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">No caller traffic recorded yet.</p>
      )}
    </section>
  );
}

function ModelTable({
  models,
  currency,
}: {
  models: ModelUsageEntry[];
  currency: string;
}) {
  return (
    <section aria-labelledby="usage-models-heading">
      <h2 id="usage-models-heading">Models</h2>
      <p className="hint">
        The served model, not the requested route name, so a price can be
        matched to what actually ran.
      </p>
      {models.length ? (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Today</th>
              <th>7 days</th>
              <th>30 days</th>
              <th>All time</th>
              <th>Requests</th>
            </tr>
          </thead>
          <tbody>
            {models.map((model) => (
              <tr key={model.model}>
                <td>
                  <strong>{model.model}</strong>
                  <small>{currency ? "Priced" : "No price set"}</small>
                </td>
                <td>{tokenLabel(model.day.total_tokens)}</td>
                <td>{tokenLabel(model.week.total_tokens)}</td>
                <td>{tokenLabel(model.month.total_tokens)}</td>
                <td>{tokenLabel(model.all_time.total_tokens)}</td>
                <td>{count(model.all_time.requests)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">
          No per-model rows yet. They begin with the next request after this
          release.
        </p>
      )}
    </section>
  );
}

function AccountTable({ accounts }: { accounts: AccountSummary[] }) {
  return (
    <section aria-labelledby="usage-accounts-heading">
      <h2 id="usage-accounts-heading">Accounts</h2>
      <p className="hint">
        A user account ties a person's keys and devices to a level with its own
        limits. Open Settings › Accounts to create one.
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
                <td>{account.status}</td>
                <td>{windowUsedLabel(account)}</td>
                <td>{concurrencyLabel(account)}</td>
                <td>{count(account.key_count)}</td>
                <td>{count(account.device_count)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="hint">
          No accounts yet. Shared callers stay unblocked whether or not accounts
          are enabled.
        </p>
      )}
    </section>
  );
}

export function AccountUsagePanel({ usage }: { usage: AccountUsageReport }) {
  return (
    <div className="account-usage-panel">
      <h3>Usage history</h3>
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
                <td>{count(totals.prompt_tokens)}</td>
                <td>{count(totals.completion_tokens)}</td>
                <td>{count(totals.estimated_tokens)}</td>
                <td>{tokenLabel(totals.total_tokens)}</td>
                <td>{count(totals.requests)}</td>
                <td>{money(usage.charge[key], usage.charge.currency)}</td>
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
                <th>All time</th>
              </tr>
            </thead>
            <tbody>
              {usage.keys.map((key) => (
                <tr key={key.key_id}>
                  <td>{key.name}</td>
                  <td>{tokenLabel(key.ranges.day.total_tokens)}</td>
                  <td>{tokenLabel(key.ranges.month.total_tokens)}</td>
                  <td>{tokenLabel(key.ranges.all_time.total_tokens)}</td>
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
                <th>All time</th>
              </tr>
            </thead>
            <tbody>
              {usage.models.map((model) => (
                <tr key={model.model}>
                  <td>{model.model}</td>
                  <td>{tokenLabel(model.month.total_tokens)}</td>
                  <td>{tokenLabel(model.all_time.total_tokens)}</td>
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
  if (!currency) return "—";
  return currency + " " + value.toFixed(4);
}

function chargeLabel(charge: UsageCharge): string {
  return money(charge.all_time, charge.currency);
}

function basisLabel(basis: CallerUsageDetail["basis"]): string {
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
  if (!usage) return "—";
  if (usage.max_concurrency === null) return "unlimited";
  return count(usage.active_requests) + " / " + count(usage.max_concurrency);
}
