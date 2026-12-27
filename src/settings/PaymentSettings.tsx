import { useEffect, useState } from "react";
import { api, post, put } from "../api";
import { Billing, type Balance } from "../Billing";
import { Field, Select, Switch } from "../components";
import type { AccountLevel } from "../types";
import { useAccounts } from "../useAccounts";
import { canLeave, useDraftGuard } from "../draftGuard";

interface Settings {
  enabled: boolean;
  provider: string;
  origin: string;
  stripe_live: boolean;
  paypal_live: boolean;
  [key: string]: boolean | string;
}
const labels: Record<string, string> = {
  stripe_key: "Stripe secret key",
  stripe_webhook: "Stripe signing secret",
  paypal_id: "PayPal client ID",
  paypal_secret: "PayPal client secret",
  paypal_webhook: "PayPal webhook ID",
};

function Provider() {
  const [saved, setSaved] = useState<Settings>();
  const [draft, setDraft] = useState<Settings>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useDraftGuard(draft !== saved);
  function load(value: Settings) {
    if (
      typeof value?.origin !== "string" ||
      !["stripe", "paypal"].includes(value.provider)
    ) {
      setError("Payment settings unavailable. Reload the console.");
      return;
    }
    setSaved(value);
    setDraft(value);
  }
  useEffect(() => {
    api<Settings>("/api/v1/payments")
      .then(load)
      .catch((e) => setError(e.message));
  }, []);
  if (!draft || !saved) return error ? <p role="alert">{error}</p> : null;
  const stripe = draft.provider === "stripe";
  const live = draft.provider + "_live";
  function change(key: string, value: string | boolean) {
    setDraft({ ...draft!, [key]: value });
    setNotice("");
    setError("");
  }
  return (
    <details className="mail-settings">
      <summary>
        Online payments
        <span>
          {saved.enabled
            ? (saved.provider === "stripe" ? "Stripe" : "PayPal") +
              (saved[saved.provider + "_live"] ? " · Live" : " · Test")
            : "Off · Manual billing"}
        </span>
      </summary>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          setNotice("");
          setBusy(true);
          const payload: Record<string, string | boolean> = {};
          for (const [key, value] of Object.entries(draft)) {
            if (!key.endsWith("_saved") && (!labels[key] || value))
              payload[key] = value;
          }
          try {
            load(await put<Settings>("/api/v1/payments", payload));
            setNotice(
              "Payment settings saved. Verify checkout before accepting payments.",
            );
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="setting-row">
          <div>
            <strong>Offer online checkout</strong>
            <p>
              Applies to new purchases. Existing subscriptions continue with
              their original provider.
            </p>
          </div>
          <Switch
            checked={draft.enabled}
            label="Offer online checkout"
            onChange={() => change("enabled", !draft.enabled)}
          />
        </div>
        <div className="field-pair">
          <Field label="Payment provider">
            <Select
              label="Payment provider"
              value={draft.provider}
              onChange={(v) => change("provider", v)}
            >
              <option value="stripe">Stripe</option>
              <option value="paypal">PayPal</option>
            </Select>
          </Field>
          <Field label="Payment environment">
            <Select
              label="Payment environment"
              value={draft[live] ? "live" : "test"}
              onChange={(v) => change(live, v === "live")}
            >
              <option value="test">Test / sandbox</option>
              <option value="live">Live payments</option>
            </Select>
          </Field>
        </div>
        <p className="hint">
          {draft[live]
            ? "Live checkout charges real money."
            : "Use an isolated test router. Sandbox payments grant usable credit on this installation."}{" "}
          Switching environments requires fresh credentials.
        </p>
        <Field
          label="Public router address"
          hint="Enter the HTTPS address without /portal."
        >
          <input
            type="url"
            required={draft.enabled}
            value={draft.origin}
            placeholder="https://router.example.org"
            onChange={(e) => change("origin", e.target.value)}
          />
        </Field>
        <div className="hint">
          Register this webhook in {stripe ? "Stripe" : "PayPal"}
          <p>
            <code>
              {draft.origin.replace(/\/$/, "") || "https://router.example.org"}
              /api/v1/payments/{draft.provider}
            </code>
          </p>
          Subscribe to{" "}
          <code>
            {stripe
              ? "checkout.session.completed, checkout.session.expired, invoice.paid, customer.subscription.deleted"
              : "CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, BILLING.SUBSCRIPTION.ACTIVATED, PAYMENT.SALE.COMPLETED, BILLING.SUBSCRIPTION.CANCELLED, BILLING.SUBSCRIPTION.EXPIRED"}
          </code>
          .
        </div>
        {Object.entries(labels).map(
          ([key, label]) =>
            key.startsWith(draft.provider) && (
              <Field key={key} label={label}>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    saved[key + "_saved"] && draft[live] === saved[live]
                      ? "Saved · leave blank to keep"
                      : "Required for checkout"
                  }
                  value={String(draft[key] || "")}
                  onChange={(e) => change(key, e.target.value)}
                />
              </Field>
            ),
        )}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <footer>
          <button
            type="button"
            onClick={() => {
              setDraft(saved);
              setError("");
              setNotice("");
            }}
          >
            Discard edits
          </button>
          <button className="primary" disabled={busy || draft === saved}>
            Save payment settings
          </button>
        </footer>
      </form>
    </details>
  );
}

function PlanEditor({
  account,
  currency,
}: {
  account: string;
  currency: string;
}) {
  const path = "/api/v1/accounts/" + encodeURIComponent(account) + "/billing";
  const [plan, setPlan] = useState<Balance>();
  const [mode, setMode] = useState("off");
  const [unit, setUnit] = useState("money");
  const [money, setMoney] = useState(currency);
  const [price, setPrice] = useState("");
  const [allowance, setAllowance] = useState("");
  const [paypal, setPaypal] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [allowOnline, setAllowOnline] = useState(true);
  const [credit, setCredit] = useState("");
  const [ref, setRef] = useState("");
  useDraftGuard(dirty || !!ref || !!credit);
  function load(value: Balance) {
    setPlan(value);
    setAllowOnline(value.online_allowed !== false);
    setMode(value.mode);
    setUnit(value.unit || "money");
    setMoney(value.currency || currency);
    setPrice(Number(value.price) ? value.price : "");
    setAllowance(Number(value.allowance) ? value.allowance : "");
    setPaypal(value.paypal_plan || "");
    setDirty(false);
    setRef("");
    setCredit("");
  }
  useEffect(() => {
    api<Balance>(path)
      .then(load)
      .catch((e) => setError(e.message));
  }, [path]);
  if (!plan) return error ? <p role="alert">{error}</p> : null;
  const purchase = mode === "prepaid" || mode === "subscription";
  const monthly = plan.mode === "subscription";
  async function save(manual: boolean) {
    if (!plan) return;
    const close = plan.mode !== "off" && !manual;
    if (
      close &&
      !window.confirm(
        "Replace this account’s plan? Any balance, debt and paid time will be closed. Settle them first.",
      )
    )
      return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      if (manual)
        load(
          await post<Balance>(path + "/credit", {
            revision: plan.revision,
            reference: ref,
            amount: monthly ? plan.allowance : credit,
          }),
        );
      else
        load(
          await put<Balance>(path, {
            revision: plan.revision,
            mode,
            unit,
            currency: money,
            price: purchase ? price : "0",
            allowance: purchase ? allowance : "0",
            paypal_plan: mode === "subscription" ? paypal : "",
            close_balance: close,
            online_allowed: allowOnline,
          }),
        );
      setNotice(manual ? "Credit recorded." : "Plan saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Billing plan={plan} />
      {plan.order && (
        <div className="change-preview">
          <p>
            {plan.provider === "stripe" ? "Stripe" : "PayPal"} · {plan.order} ·{" "}
            {plan.provider_reference}
          </p>
          {plan.order === "pending" && (
            <p>
              Check the provider dashboard first. Only close an unpaid checkout
              after it has expired or been voided there.
            </p>
          )}
          <button
            disabled={busy}
            onClick={async () => {
              if (
                !window.confirm(
                  plan.order === "pending"
                    ? "I verified this checkout cannot collect a payment. Close it locally?"
                    : "Cancel automatic renewal with the provider? Paid time remains available.",
                )
              )
                return;
              setBusy(true);
              setError("");
              setNotice("");
              try {
                load(await post<Balance>(path + "/close/" + plan.order_id));
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {plan.order === "pending"
              ? "Close abandoned checkout"
              : "Cancel renewal"}
          </button>
        </div>
      )}
      <form
        className="settings-form"
        onChange={() => {
          setDirty(true);
          setNotice("");
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <Field label="Billing method">
          <Select label="Billing method" value={mode} onChange={setMode}>
            <option value="off">Off · Level limits only</option>
            <option value="api">Metered API · Pay after use</option>
            <option value="prepaid">Prepaid · Buy a fixed amount</option>
            <option value="subscription">
              Subscription · Monthly allowance
            </option>
          </Select>
        </Field>
        {mode !== "off" && (
          <>
            <div className="field-pair">
              {purchase && (
                <Field label="Allowance type">
                  <Select
                    label="Allowance type"
                    value={unit}
                    onChange={setUnit}
                  >
                    <option value="money">Monetary credit</option>
                    <option value="tokens">Tokens</option>
                  </Select>
                </Field>
              )}
              <Field label="Billing currency">
                <input
                  required
                  pattern="[A-Z]{3}"
                  maxLength={3}
                  value={money}
                  onChange={(e) => setMoney(e.target.value.toUpperCase())}
                />
              </Field>
            </div>
            {purchase && (
              <div className="field-pair">
                <Field
                  label={
                    mode === "subscription" ? "Monthly price" : "Purchase price"
                  }
                >
                  <input
                    required
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                </Field>
                <Field
                  label={
                    unit === "tokens" ? "Token allowance" : "Credit granted"
                  }
                >
                  <input
                    required
                    type="number"
                    min={unit === "tokens" ? 1 : 0.01}
                    step={unit === "tokens" ? 1 : 0.01}
                    value={allowance}
                    onChange={(e) => setAllowance(e.target.value)}
                  />
                </Field>
              </div>
            )}
            {mode === "subscription" && (
              <Field
                label="PayPal plan ID"
                hint="Required for PayPal checkout. Use a matching monthly plan with no trial, setup fee or added tax."
              >
                <input
                  placeholder="P-…"
                  value={paypal}
                  onChange={(e) => setPaypal(e.target.value.trim())}
                />
              </Field>
            )}
            <p className="hint">
              {purchase
                ? "Starts empty. Payment or a manual credit unlocks usage. "
                : "Usage creates a balance due without a spending cap. "}
              {!purchase || unit === "money"
                ? "Save matching model prices below first. Unpriced models will be blocked."
                : "Each input and output token costs one token."}{" "}
              Level limits still apply.
            </p>
            <label className="mail-choice">
              <input
                type="checkbox"
                checked={allowOnline}
                onChange={(e) => setAllowOnline(e.target.checked)}
              />
              Allow checkout when online payments are enabled
            </label>
          </>
        )}
        <footer>
          <button
            type="button"
            onClick={() => {
              load(plan);
              setError("");
            }}
          >
            Discard changes
          </button>
          <button className="primary" disabled={!dirty || busy}>
            Save plan
          </button>
        </footer>
      </form>
      {!dirty && plan.mode !== "off" && (
        <details className="mail-settings">
          <summary>Record manual credit</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save(true);
            }}
          >
            {monthly ? (
              <p>
                Grant one 30-day period with the saved allowance. Online
                subscriptions renew through their provider.
              </p>
            ) : (
              <Field
                label={
                  "Amount in " +
                  (plan.unit === "tokens" ? "tokens" : plan.currency)
                }
              >
                <input
                  required
                  type="number"
                  min={plan.unit === "tokens" ? 1 : 0.01}
                  step={plan.unit === "tokens" ? 1 : 0.01}
                  value={credit}
                  onChange={(e) => setCredit(e.target.value)}
                />
              </Field>
            )}
            <Field
              label="Receipt reference"
              hint="Use a unique reference to prevent double credit. Letters, digits, dots, underscores and hyphens only."
            >
              <input
                required
                value={ref}
                onChange={(e) => setRef(e.target.value)}
              />
            </Field>
            <footer>
              <button disabled={busy}>Record credit</button>
            </footer>
          </form>
        </details>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}

export function PaymentSettings({
  currency,
  levels,
}: {
  currency: string;
  levels: AccountLevel[];
}) {
  const { accounts, error, reload } = useAccounts();
  const [account, choose] = useState("");
  const selected = accounts.find((a) => a.id === account);
  const level = levels.find((l) => l.id === selected?.level_id);
  return (
    <section className="payment-settings">
      <Provider />
      <h3>Account billing</h3>
      <p className="hint">
        Choose how each account pays. Billing is off until you assign a plan.
      </p>
      <div className="section-row">
        <Field label="Billing account">
          <Select
            label="Billing account"
            value={account}
            onChange={(v) => {
              if (canLeave()) choose(v);
            }}
          >
            <option value="">Select a user</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.username}
              </option>
            ))}
          </Select>
        </Field>
        <button onClick={() => void reload()}>Refresh users</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {level?.access_type === "vip" && (
        <p className="hint">
          VIP accounts have unlimited use on their assigned routes. Change the
          account level in Settings › Accounts before enabling billing.
        </p>
      )}
      {level && level.access_type !== "vip" && (
        <p className="hint">
          {level.name} · {level.price_percent ?? 100}% of base prices for
          monetary plans.
          {level.access_type === "paid" &&
            " Turning billing off blocks requests for this account."}
        </p>
      )}
      {account && level?.access_type !== "vip" && (
        <PlanEditor key={account} account={account} currency={currency} />
      )}
    </section>
  );
}
