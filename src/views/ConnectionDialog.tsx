import { useState } from "react";
import { post } from "../api";
import { Dialog, Field, Select } from "../components";
import { CopyValue } from "../CopyValue";
import { newClient } from "../editors/defaults";
import type { Client, Config, State } from "../types";

export function textDestinations(state: State, routeId: string) {
  const engines = [];
  for (const edge of state.route_map?.route_engines ?? []) {
    if (!edge.ready || edge.route_id !== routeId) continue;
    const engine = state.engines.find((item) => item.id === edge.engine_id);
    if (
      engine &&
      engine.enabled &&
      !engine.draining &&
      engine.status === "available"
    )
      engines.push(engine);
  }
  return engines;
}

export function ConnectionDialog({
  state,
  save,
  onClose,
  onManage,
  onFix,
  onTraffic,
}: {
  state: State;
  save: (config: Config) => Promise<Config>;
  onClose: () => void;
  onManage: (client?: Client) => void;
  onFix: () => void;
  onTraffic: () => void;
}) {
  const { config } = state;
  const routes = config.routes.filter(
    (route) => textDestinations(state, route.id).length > 0,
  );
  const preferred = routes.find((route) => route.name === "auto") ?? routes[0];
  const [routeId, setRouteId] = useState(preferred?.id ?? "");
  const [name, setName] = useState("");
  const [allowCloud, setCloud] = useState(false);
  const [policy, setPolicy] = useState<Client>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const route = routes.find((item) => item.id === (routeId || preferred?.id));
  const destinations = textDestinations(state, route?.id ?? "");
  const hasLocal = destinations.some((item) => item.kind === "local");
  const hasCloud = destinations.some((item) => item.kind === "cloud");
  const matchedRequest = state.events.find(
    (event) =>
      policy &&
      event.client_id === policy.id &&
      event.requested === policy.route_names[0] &&
      event.caller?.identity_basis === "api_key",
  );
  let success: typeof matchedRequest;
  if (
    matchedRequest?.status === "completed" &&
    matchedRequest.http_status &&
    matchedRequest.http_status >= 200 &&
    matchedRequest.http_status < 300
  ) {
    success = matchedRequest;
  }
  function leave(next: () => void) {
    if (busy) return;
    if (
      key &&
      !success &&
      !window.confirm(
        "Have you saved the API key? You cannot display it again after closing.",
      )
    )
      return;
    onClose();
    next();
  }
  async function connect() {
    if (!route || busy || !name.trim()) return;
    if (
      config.clients.some(
        (client) => client.name.toLowerCase() === name.trim().toLowerCase(),
      )
    ) {
      setError(
        "That policy already exists. Choose another name or manage its existing key in Callers.",
      );
      return;
    }
    setBusy(true);
    setError("");
    const client = newClient();
    client.name = name.trim();
    client.route_names = [route.name];
    client.allow_cloud = allowCloud && hasCloud;
    try {
      await save({ ...config, clients: [...config.clients, client] });
      setPolicy(client);
      const result = await post<{ key: string }>(
        `/api/v1/clients/${client.id}/key?replace=false`,
      );
      setKey(result.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Connect a caller" onClose={() => leave(() => {})}>
      <div className="dialog-body connection-guide">
        {policy && key ? (
          <>
            <h3>Connect {policy.name}</h3>
            <p>
              In the app’s OpenAI-compatible connection settings, enter these
              three values. Save the key now. It is shown once.
            </p>
            <strong>Base URL</strong>
            <CopyValue label="Copy base URL" value={state.base_url} />
            <strong>Model or route</strong>
            <CopyValue label="Copy route name" value={policy.route_names[0]} />
            <strong>API key</strong>
            <CopyValue label="Copy key" value={key} />
            {matchedRequest && !success && (
              <p role="status">
                The router recognized this key. Latest request:{" "}
                {matchedRequest.status} {matchedRequest.http_status}. See
                Traffic for details.
              </p>
            )}
            {success ? (
              <p className="verified" role="status">
                App request verified · {success.client} · {success.requested} ·
                HTTP {success.http_status} ·{" "}
                {new Date(success.ts * 1000).toLocaleTimeString()}
              </p>
            ) : (
              <p role="status">
                {route
                  ? "Send a message from the app. Waiting for a successful reply using this key and route."
                  : "The selected route has no ready text destination. Check your engine."}{" "}
                If denied, check all three fields and inspect Traffic.
              </p>
            )}
          </>
        ) : policy ? (
          <p>
            Permission policy saved.{" "}
            {busy
              ? "Creating key…"
              : "Open this policy in Callers to check its key."}
          </p>
        ) : routes.length === 0 ? (
          <>
            <h3>No text route is ready</h3>
            <p>
              Connect a model server or resume a paused engine. Check that an
              enabled route includes a working text model.
            </p>
            <button className="primary" onClick={() => leave(onFix)}>
              Review engines and routes
            </button>
          </>
        ) : (
          <>
            <strong>Base URL</strong>
            <CopyValue label="Copy base URL" value={state.base_url} />
            <h3>Give one app access</h3>
            <p>
              Create a named permission policy and API key for this app. Other
              apps keep their current access.
            </p>
            <Field label="App name">
              <input
                value={name}
                maxLength={100}
                placeholder="Office app"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Route">
              <Select
                value={route?.id ?? ""}
                label="Route"
                onChange={(id) => {
                  setRouteId(id);
                  setCloud(false);
                }}
              >
                {!route && (
                  <option disabled value="">
                    Choose an available route
                  </option>
                )}
                {routes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </Field>
            <p>
              Only this route is granted. It follows matching models as they
              change. Direct model names and new shared access stay off.
            </p>
            {hasCloud && (
              <label>
                <input
                  type="checkbox"
                  checked={allowCloud}
                  onChange={(e) => setCloud(e.target.checked)}
                />{" "}
                Allow cloud providers on this route. They may receive prompts
                and charge for usage.
              </label>
            )}
            {route && !hasLocal && !allowCloud && (
              <p>
                This route currently needs cloud access. You can also choose a
                local route.
              </p>
            )}
            <button
              className="primary"
              disabled={
                busy || !name.trim() || !route || (!hasLocal && !allowCloud)
              }
              onClick={connect}
            >
              {busy ? "Saving…" : "Create policy and key"}
            </button>
            <p>
              A route with an optional key still requires a matching permission
              policy. Manage existing keys and shared networks in Callers.
            </p>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer>
        {key && <button onClick={() => leave(onTraffic)}>View Traffic</button>}
        <button disabled={busy} onClick={() => leave(() => onManage(policy))}>
          {policy ? "Manage this policy" : "Manage callers"}
        </button>
      </footer>
    </Dialog>
  );
}
