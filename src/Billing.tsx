import { useState } from "react";
import { post } from "./api";

export interface Balance {
  revision: string;
  mode: string;
  unit: string;
  currency: string;
  allowance: string;
  price: string;
  paypal_plan?: string;
  balance: string;
  available: string;
  held: string;
  until: number;
  order: string | null;
  provider: string;
  online: boolean;
  online_allowed: boolean;
  order_id?: string;
  provider_reference?: string;
  live: boolean;
  history: {
    ts: number;
    kind: string;
    unit: string;
    currency: string;
    amount: string;
    estimated: boolean;
  }[];
}

function format(value: string, unit: string, currency: string) {
  return (
    Number(value).toLocaleString(undefined, { maximumFractionDigits: 12 }) +
    " " +
    (unit === "tokens" ? "tokens" : currency)
  );
}

export function Billing({
  plan,
  portal = false,
}: {
  plan: Balance;
  portal?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (plan.mode === "off") return null;
  const api = plan.mode === "api";
  const monthly = plan.mode === "subscription";
  const paid = plan.until * 1000 > Date.now();
  const provider = plan.provider === "stripe" ? "Stripe" : "PayPal";
  const amount = (value: string) => format(value, plan.unit, plan.currency);
  const due = Number(plan.balance) < 0;
  const price = api
    ? Math.floor(-Number(plan.balance) * 100 + 1e-8) / 100
    : Number(plan.price);
  const pending = plan.order === "pending";
  const canBuy =
    plan.online && !paid && plan.order !== "active" && (pending || price > 0);
  async function submit(cancel: boolean) {
    if (
      cancel &&
      !window.confirm(
        "Stop future payments? Your current paid allowance lasts until the date shown.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      if (cancel) {
        await post("/api/v1/portal/cancel-renewal");
        window.location.reload();
      } else {
        const result = await post<{ url: string }>("/api/v1/portal/checkout");
        window.location.assign(result.url);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="permission-group">
      <h3>
        {api
          ? "Metered API"
          : monthly
            ? "Monthly subscription"
            : "Prepaid balance"}
      </h3>
      <strong>
        {api
          ? (due ? "Amount due " : "Credit ") +
            format(
              String(Math.abs(Number(plan.balance))),
              "money",
              plan.currency,
            )
          : amount(plan.available) + " available"}
      </strong>
      <p className="hint">
        {amount(plan.held)} reserved by active requests.{" "}
        {api
          ? "Charges accrue as you use the API."
          : amount(plan.allowance) +
            " for " +
            plan.price +
            " " +
            plan.currency +
            (monthly
              ? " each month. Unused allowance expires."
              : " per purchase.")}
      </p>
      {monthly && (
        <p>
          {paid
            ? "Paid through " + new Date(plan.until * 1000).toLocaleString()
            : "No current paid period"}
          {plan.order === "active" ? " · Renews via " + provider : ""}
        </p>
      )}
      {portal && (
        <>
          {!plan.online && !paid && (
            <p className="hint">
              Contact the administrator for payment or credit.
            </p>
          )}
          {canBuy && (
            <>
              <button
                className="primary portal-cta"
                disabled={busy}
                onClick={() => submit(false)}
              >
                {pending
                  ? "Resume checkout"
                  : monthly
                    ? "Subscribe"
                    : api
                      ? "Pay " + price.toFixed(2) + " " + plan.currency
                      : "Buy credit"}{" "}
                with {provider}
                {!plan.live ? " (test)" : ""}
              </button>
              <p className="hint">
                Your balance updates after payment confirmation. Refresh if you
                just paid.
              </p>
            </>
          )}
          {plan.order === "active" && (
            <button disabled={busy} onClick={() => submit(true)}>
              Cancel renewal
            </button>
          )}
          <button className="subtle" onClick={() => window.location.reload()}>
            Refresh balance
          </button>
          {error && <p role="alert">{error}</p>}
        </>
      )}
      {plan.history.length > 0 && (
        <details>
          <summary>Recent transactions</summary>
          {plan.history.map((item, i) => (
            <p className="hint" key={i}>
              {new Date(item.ts * 1000).toLocaleString()} · {item.kind}
              {item.estimated ? " (estimated)" : ""} ·{" "}
              {format(item.amount, item.unit, item.currency)}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
