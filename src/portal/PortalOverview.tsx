import { Billing } from "../Billing";
import { CopyValue } from "../CopyValue";
import { KeyRound } from "lucide-react";

import type { PortalMe } from "./types";
import { UsageMeter } from "./UsageMeter";

export function PortalOverview({
  me,
  onKeys,
  onUsage,
}: {
  me: PortalMe;
  onKeys: () => void;
  onUsage: () => void;
}) {
  const level = me.level;
  return (
    <section className="portal-page">
      <div className="section-heading">
        <div>
          <h1>{me.account.name || me.account.username}</h1>
          <p>
            {level
              ? `${level.name}${level.description ? " · " + level.description : ""}`
              : "No level is assigned to this account. Ask the administrator."}
          </p>
        </div>
      </div>
      {me.billing && <Billing plan={me.billing} portal />}
      {me.usage && (
        <div className="permission-group">
          <h2>Account usage</h2>
          <UsageMeter usage={me.usage} />
          <button className="subtle portal-cta" onClick={onUsage}>
            View usage by key and model
          </button>
        </div>
      )}
      <div className="permission-group">
        <h2>Connect</h2>
        <p className="hint">
          Point any OpenAI-compatible client at this address with one of your
          keys.
        </p>
        <CopyValue
          key={me.base_url}
          value={me.base_url}
          label="Copy base URL"
        />
        <button className="primary portal-cta" onClick={onKeys}>
          <KeyRound size={16} />
          {me.keys.length ? "Manage API keys" : "Create your first API key"}
        </button>
      </div>
      {level && (
        <div className="permission-group">
          <h2>What you can use</h2>
          {level.routes.length ? (
            <ul className="portal-routes">
              {level.routes.map((route) => (
                <li key={route.name}>
                  <span
                    className={`status-dot ${route.ready ? "available" : "unavailable"}`}
                    title={route.ready ? "Ready" : "No engine ready"}
                  />
                  <strong>{route.name}</strong>
                  <span>
                    {(route.purpose ? route.purpose + " · " : "") +
                      (route.operations?.length
                        ? route.operations
                            .map((operation) => operation.replaceAll("_", " "))
                            .join(", ") + " · "
                        : "") +
                      (route.ready ? "Ready" : "No engine is ready right now")}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">This level allows no routes yet.</p>
          )}
          <dl className="portal-facts">
            {level.access_type === "vip" && (
              <>
                <dt>VIP access</dt>
                <dd>Unlimited on assigned routes</dd>
              </>
            )}
            {level.access_type === "paid" && me.billing?.mode === "off" && (
              <>
                <dt>Billing</dt>
                <dd>Ask the administrator to assign your plan.</dd>
              </>
            )}
            {me.billing &&
              me.billing.mode !== "off" &&
              me.billing.unit !== "tokens" &&
              level.price_percent && (
                <>
                  <dt>Usage rate</dt>
                  <dd>{level.price_percent}% of base rates</dd>
                </>
              )}
            <dt>Cloud engines</dt>
            <dd>{level.allow_cloud ? "Yes" : "No"}</dd>
            <dt>Direct model IDs</dt>
            <dd>{level.allow_direct_models ? "Yes" : "No"}</dd>
            {level.model_patterns.length > 0 && (
              <>
                <dt>Model patterns</dt>
                <dd>{level.model_patterns.join(", ")}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </section>
  );
}
