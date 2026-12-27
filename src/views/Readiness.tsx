import type { State } from "../types";
import { textDestinations } from "./ConnectionDialog";
import { currentRequests, isRequestActive } from "../request-status";

export function Readiness({
  state,
  onConnect,
  onReview,
  onTraffic,
  onRoutes,
}: {
  state: State;
  onConnect: () => void;
  onReview: () => void;
  onTraffic: () => void;
  onRoutes: () => void;
}) {
  const ready = state.config.routes.filter(
    (route) => textDestinations(state, route.id).length,
  );
  const paused = state.engines.filter((engine) => engine.draining);
  const available = state.engines.some(
    (engine) => engine.status === "available" && engine.models.length,
  );
  const events = currentRequests(state.events);
  const active = events.filter((event) => isRequestActive(event.status));
  const denied = events.filter(
    (event) =>
      event.status === "denied" &&
      event.caller?.identity_basis !== "operator_test",
  );
  const needsSetup = state.setup_required || !state.app_verified;
  return (
    <section className="readiness" aria-label="Router readiness">
      <div className="readiness-line">
        <strong>
          {ready.length} of {state.config.routes.length} text routes ready
        </strong>
        <span>{paused.length} engines paused</span>
        <button onClick={onTraffic}>
          {active.length} active · {denied.length} app denials in recent Traffic
        </button>
      </div>
      {needsSetup && (
        <>
          <h2>First-use setup</h2>
          <ol>
            <li>
              {available
                ? "Server responded with models."
                : "Connect an engine below and check its model list."}
            </li>
            <li>
              {ready.length
                ? "Available routes: " +
                  ready.map((route) => route.name).join(", ")
                : "Check that a route can reach a text model."}
            </li>
            <li>Give your app a key or review existing access.</li>
            <li>
              Send a message from your app. A console policy test checks only
              routing.
            </li>
          </ol>
          <div className="actions">
            {ready.length > 0 && (
              <button className="primary" onClick={onConnect}>
                Set up an app
              </button>
            )}
            {available && !ready.length && (
              <button onClick={onRoutes}>Check routes</button>
            )}
            <button onClick={onReview}>Review access</button>
          </div>
        </>
      )}
      {!needsSetup && !ready.length && (
        <button onClick={onRoutes}>Check route destinations</button>
      )}
    </section>
  );
}
