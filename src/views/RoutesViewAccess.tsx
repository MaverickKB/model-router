import { useState } from "react";
import { post } from "../api";
import { callerClientLabel } from "../caller-identity";
import { Select } from "../components";
import { DecisionView } from "../editors/DecisionView";
import type {
  Client,
  Config,
  Decision,
  EngineView,
  ObservedCaller,
  Route,
  RouteMap,
} from "../types";
import { workloadLabel } from "../workload";

const identity = {
  api_key: "Caller key",
  account_key: "Account key",
  registered_device: "Registered device",
  source_network: "Network access",
  shared_access: "No caller key",
  unassigned: "Key not recognized",
  operator_test: "Console test",
};

function appLabel(caller: ObservedCaller) {
  const name = caller.workload
    ? workloadLabel(caller)
    : caller.reported_name || callerClientLabel(caller);
  return [
    name,
    caller.source_label || caller.source_address,
    identity[caller.identity_basis],
  ].join(" · ");
}

export function RouteAccess({
  config,
  engines,
  topology,
  callers,
  onCaller,
  test,
  initialRoute,
}: {
  config: Config;
  engines: EngineView[];
  topology?: RouteMap;
  callers: ObservedCaller[];
  onCaller: (client: Client) => void;
  test: boolean;
  initialRoute?: string;
}) {
  const [routeId, setRouteId] = useState(
    initialRoute || config.routes[0]?.id || "",
  );
  const [callerId, setCallerId] = useState("");
  const [search, setSearch] = useState("");
  const route = config.routes.find((item) => item.id === routeId);
  const apps = callers.filter(
    (item) => item.identity_basis !== "operator_test",
  );
  const caller = apps.find((item) => item.id === callerId);
  const policy = config.clients.find((item) => item.id === callerId);
  const edge = topology?.caller_routes.find(
    (entry) => entry.route_id === routeId && entry.caller_id === caller?.id,
  );
  const matched = config.clients.find((item) => item.id === edge?.policy_id);
  let reason = edge?.reason || "Waiting for access details";
  if (reason === "Route is outside the client's allowlist") {
    reason = "This connection lacks permission for the route.";
  }
  const needsKey =
    caller?.identity_basis === "unassigned" ||
    caller?.identity_basis === "shared_access" ||
    caller?.identity_basis === "source_network";
  const destinations = [];
  for (const engine of engines) {
    if (!edge?.ready_engines.includes(engine.id)) continue;
    const path = edge.ready_paths?.find(
      (entry) => entry.engine_id === engine.id,
    );
    destinations.push(
      path?.tier === "fallback" ? engine.name + " (backup)" : engine.name,
    );
  }
  const filter = search.trim().toLowerCase();
  const options = [];
  for (const app of apps) {
    const label = appLabel(app);
    if (filter && !label.toLowerCase().includes(filter)) continue;
    options.push(
      <option key={app.id} value={app.id}>
        {label} · {app.id.slice(-6)}
      </option>,
    );
  }
  if (!config.routes.length)
    return (
      <p className="hint">Add a route to check where apps can send requests.</p>
    );
  return (
    <section
      className="route-access"
      aria-label={test ? "Console test" : "App access"}
    >
      <h3>
        {test
          ? "Test a saved permission policy"
          : "Where can this app send text?"}
      </h3>
      <div className="route-choices">
        {!test && apps.length > 10 && (
          <label>
            Find an app
            <input
              type="search"
              value={search}
              placeholder="App or host"
              onChange={(event) => {
                setSearch(event.target.value);
                setCallerId("");
              }}
            />
          </label>
        )}
        {test ? (
          <label>
            Permission policy
            <Select
              label="Permission policy"
              value={policy?.id || ""}
              onChange={setCallerId}
            >
              <option value="">Select a policy</option>
              {config.clients.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </label>
        ) : (
          <label>
            Observed app
            <Select
              label="Observed app"
              value={caller?.id || ""}
              onChange={setCallerId}
            >
              <option value="">
                {options.length
                  ? "Choose a connection"
                  : "No matching connections"}
              </option>
              {options}
            </Select>
          </label>
        )}
        <label>
          Route
          <Select label="Route" value={route?.id || ""} onChange={setRouteId}>
            {!route && <option value="">Select a route</option>}
            {config.routes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {test && route && (
        <PolicyCheck
          key={JSON.stringify([route.id, callerId, config.revision])}
          route={route}
          policy={policy}
        />
      )}
      {test && !config.clients.length && (
        <p>Open Callers and create a permission policy first.</p>
      )}
      {!test && (
        <>
          {!apps.length && (
            <p>
              Send a request from your app to see it here. Console tests are
              listed separately in Traffic.
            </p>
          )}
          {caller && route && (
            <div role="status">
              <p>
                {appLabel(caller)} → {route.name} →{" "}
                <strong className={destinations.length ? "ready" : "blocked"}>
                  {destinations.join(", ") || reason}
                </strong>
              </p>
              {matched && (
                <button
                  className="text-button"
                  onClick={() => onCaller(matched)}
                >
                  Review policy · {matched.name}
                </button>
              )}
              {caller.account_id && (
                <p>Review this account’s level in Settings › Accounts.</p>
              )}
              {!destinations.length && needsKey && (
                <p>
                  Check the app’s API key. Use Connect a caller to set up its
                  own access.
                </p>
              )}
            </div>
          )}
          {route && (
            <p className="hint">
              {route.require_caller_key
                ? "This route requires a caller key."
                : route.internal_free_only
                  ? "Keyless access requires a direct local, LAN or Tailscale connection and matching permissions."
                  : "A key is optional only when network or default permissions allow this route."}{" "}
              Capacity and request features are checked when the app sends a
              request.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function PolicyCheck({ route, policy }: { route: Route; policy?: Client }) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [trial, setTrial] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function check(send: boolean) {
    if (!policy || busy) return;
    setBusy(true);
    setError("");
    setTrial("");
    setDecision(null);
    try {
      if (send) {
        const result = await post<{
          choices: {
            message: { content?: string; reasoning_content?: string };
          }[];
        }>("/api/v1/try-route", { client_id: policy.id, route: route.name });
        const message = result.choices?.[0]?.message;
        const reply = message?.content || message?.reasoning_content;
        if (!reply?.trim()) throw new Error("The engine returned no text.");
        setTrial(reply);
      } else {
        setDecision(
          await post<Decision>("/api/v1/explain", {
            client_id: policy.id,
            payload: { model: route.name },
          }),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p>
        Console tests apply the policy directly and skip the app’s sign-in.
        Preview checks destinations only. Testing sends a short greeting and may
        incur provider charges.
      </p>
      <div className="inline-control">
        <button disabled={!policy || busy} onClick={() => check(false)}>
          Preview destinations
        </button>
        <button disabled={!policy || busy} onClick={() => check(true)}>
          Test this policy
        </button>
      </div>
      {busy && <p role="status">Checking policy…</p>}
      {decision && <DecisionView decision={decision} />}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {trial && (
        <div role="status" className="trial-result">
          <strong>Console reply only. App access remains unverified.</strong>
          <p>{trial}</p>
          <p>Send a request from the app and check its result in Traffic.</p>
        </div>
      )}
    </>
  );
}
