import {
  ArrowDown,
  Plus,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { canLeave, useDraftGuard } from "../draftGuard";
import {
  Choice,
  Dialog,
  Field,
  ListInput,
  Select,
  Switch,
  toggle,
} from "../components";
import { requireUnchanged, sameRecord } from "../editor-state";
import type { Config, EngineView, Route, RouteMap, Selector } from "../types";

type SaveConfig = (config: Config) => Promise<Config>;
function Selection({
  value,
  onChange,
  engines,
  label,
}: {
  value: Selector;
  onChange: (s: Selector) => void;
  engines: EngineView[];
  label: string;
}) {
  const eligible = engines.filter(
    (e) => value.kind === "any" || e.kind === value.kind,
  );
  return (
    <div className="policy-stage">
      <div className="stage-title">
        <h3>{label}</h3>
        <Select
          label={`${label} location`}
          value={value.kind}
          onChange={(kind) =>
            onChange({
              ...value,
              kind: kind as Selector["kind"],
              engine_ids: [],
            })
          }
        >
          <option value="local">Local engines</option>
          <option value="cloud">Cloud providers</option>
          <option value="any">Local and cloud</option>
        </Select>
      </div>
      <Choice
        checked={!value.engine_ids.length}
        onClick={() => onChange({ ...value, engine_ids: [] })}
      >
        Any matching engine, including newly discovered ones
      </Choice>
      <div className="engine-choices">
        {eligible.map((e) => (
          <Choice
            key={e.id}
            checked={value.engine_ids.includes(e.id)}
            onClick={() =>
              onChange({ ...value, engine_ids: toggle(value.engine_ids, e.id) })
            }
          >
            <span className={`status-dot ${e.status}`} />
            {e.name}
            {e.draining && " · Paused for new requests"}
          </Choice>
        ))}
      </div>
      {!eligible.length && (
        <p className="hint">
          Connect a{" "}
          {value.kind === "cloud" ? "cloud provider" : "matching engine"} in
          Overview. This policy will wait for an eligible model.
        </p>
      )}
      <Field
        label="Model selection"
        hint="* follows the live catalog as models change. Use model names or patterns to narrow this purpose."
      >
        <ListInput
          aria-label={`${label} model selection`}
          values={value.model_patterns}
          onValues={(values) => onChange({ ...value, model_patterns: values })}
        />
      </Field>
      <details className="advanced">
        <summary>Match engine tags</summary>
        <ListInput
          aria-label={`${label} tags`}
          placeholder="Optional tags, separated by commas"
          values={value.tags}
          onValues={(values) => onChange({ ...value, tags: values })}
        />
      </details>
    </div>
  );
}

export function RouteEditor({
  initial,
  config,
  engines,
  save,
  topology,
  onDelete,
  onClose,
}: {
  initial: Route;
  config: Config;
  engines: EngineView[];
  save: SaveConfig;
  topology?: RouteMap;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const [draft, set] = useState(initial),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [confirmRemoval, setConfirmRemoval] = useState(false);
  const [baseline, setBaseline] = useState(
    config.routes.find((r) => r.id === initial.id),
  );
  const changed = !sameRecord(baseline ?? initial, draft);
  useDraftGuard(changed);
  async function removeRoute() {
    if (!baseline || busy) return;
    setBusy(true);
    try {
      requireUnchanged(
        baseline,
        config.routes.find((route) => route.id === baseline.id),
        "route",
      );
      await onDelete();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConfirmRemoval(false);
      setBusy(false);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      requireUnchanged(
        baseline,
        config.routes.find((r) => r.id === draft.id),
        "route",
      );
      const saved = await save({
        ...config,
        routes: [...config.routes.filter((r) => r.id !== draft.id), draft],
      });
      const savedRoute = saved.routes.find((r) => r.id === draft.id)!;
      setBaseline(savedRoute);
      set(savedRoute);
      setError("");
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form className="detail-editor route-editor" onSubmit={submit}>
        <div className="detail-heading">
          <div>
            <p className="eyebrow">Route policy</p>
            <h2>{baseline?.name || "New route"}</h2>
          </div>
          <div className="actions">
            <Switch
              checked={draft.enabled}
              onChange={() => set({ ...draft, enabled: !draft.enabled })}
              label="Enable route"
            />
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              onClick={() => {
                if (canLeave()) onClose();
              }}
              aria-label="Back to routes"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="field-pair">
          <Field label="Route name" hint="The stable name your caller uses.">
            <input
              required
              value={draft.name}
              placeholder="e.g. research"
              onChange={(e) => set({ ...draft, name: e.target.value })}
            />
          </Field>
          <Field label="Purpose">
            <input
              placeholder="What this route is for"
              value={draft.purpose}
              onChange={(e) => set({ ...draft, purpose: e.target.value })}
            />
          </Field>
        </div>
        <div className="setting-row">
          <div>
            <strong>Caller key for this route</strong>
            <p>
              {draft.require_caller_key
                ? "Only callers presenting a valid key can request this route."
                : "Without a key, an app needs a matching network or default policy that grants this route. A named caller key identifies the app directly."}
            </p>
          </div>
          <Switch
            label="Require a caller key for this route"
            checked={draft.require_caller_key}
            onChange={() =>
              set({
                ...draft,
                require_caller_key: !draft.require_caller_key,
              })
            }
          />
        </div>
        {!draft.require_caller_key && (
          <div className="setting-row">
            <div>
              <strong>Limit keyless access to LAN and Tailscale</strong>
              <p>
                Allow shared access only from direct local, LAN or Tailscale
                connections. Forwarded requests need a key. Existing keys keep
                their assigned permissions.
              </p>
            </div>
            <Switch
              label="Limit keyless access to LAN and Tailscale"
              checked={!!draft.internal_free_only}
              onChange={() =>
                set({ ...draft, internal_free_only: !draft.internal_free_only })
              }
            />
          </div>
        )}
        <div className="setting-row">
          <div>
            <strong>Show only the route name</strong>
            <p>
              Use the route name in API responses and customer usage history.
              Hide matching backend IDs from direct access for callers of this
              route. Operators still see the actual model. Check the purpose
              text and other public routes for names you want to keep private.
            </p>
          </div>
          <Switch
            label="Show only the route name"
            checked={!!draft.hide_served_model}
            onChange={() =>
              set({ ...draft, hide_served_model: !draft.hide_served_model })
            }
          />
        </div>
        <Selection
          label="Primary"
          value={draft.primary}
          onChange={(primary) => set({ ...draft, primary })}
          engines={engines}
        />
        <div className="stage-connection">
          <ArrowDown size={17} />
          <span>If the primary cannot serve the request</span>
        </div>
        {draft.fallback ? (
          <>
            <Selection
              label="Backup"
              value={draft.fallback}
              onChange={(fallback) => set({ ...draft, fallback })}
              engines={engines}
            />
            <button
              type="button"
              className="text-button"
              onClick={() => set({ ...draft, fallback: null })}
            >
              Remove backup
            </button>
          </>
        ) : (
          <button
            type="button"
            className="add-backup"
            onClick={() =>
              set({
                ...draft,
                fallback: {
                  kind: "cloud",
                  engine_ids: [],
                  model_patterns: ["*"],
                  tags: [],
                },
              })
            }
          >
            <Plus size={17} />
            <span>
              Add a backup
              <small>
                Used only when primary candidates fail or are unavailable.
              </small>
            </span>
          </button>
        )}
        <Field
          label="When several models qualify"
          hint={
            draft.strategy === "task_load"
              ? "Set each model’s specialties in Engine settings. The router matches the task and considers current load within the primary group before trying backups."
              : undefined
          }
        >
          <Select
            label="When several models qualify"
            value={draft.strategy}
            onChange={(strategy) =>
              set({ ...draft, strategy: strategy as Route["strategy"] })
            }
          >
            <option value="task_load">Match the task and balance load</option>
            <option value="least_busy">Choose the least busy engine</option>
            <option value="ordered">Follow the selected engine order</option>
          </Select>
        </Field>
        <details className="advanced">
          <summary>
            <SlidersHorizontal size={15} />
            Request defaults
          </summary>
          <Field
            label="Thinking"
            hint="Applied only when the caller leaves the option unset."
          >
            <Select
              value={String(
                (
                  draft.defaults.chat_template_kwargs as
                    { thinking?: boolean } | undefined
                )?.thinking ?? "default",
              )}
              onChange={(v) =>
                set({
                  ...draft,
                  defaults: {
                    ...draft.defaults,
                    chat_template_kwargs: {
                      ...((draft.defaults.chat_template_kwargs as object) ||
                        {}),
                      thinking: v === "default" ? undefined : v === "true",
                    },
                  },
                })
              }
            >
              <option value="default">Engine default</option>
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </Select>
          </Field>
        </details>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer className="editor-footer">
          {baseline && (
            <button
              type="button"
              className="danger text-button"
              disabled={busy}
              onClick={() => setConfirmRemoval(true)}
            >
              <Trash2 size={15} />
              Remove route
            </button>
          )}
          <button
            className="primary"
            disabled={busy || (!changed && !!baseline)}
          >
            <Save size={15} />
            {busy ? "Saving…" : "Save route"}
          </button>
        </footer>
      </form>
      {baseline && confirmRemoval && (
        <Dialog
          title={`Remove route ${baseline.name}?`}
          onClose={() => setConfirmRemoval(false)}
        >
          <div className="dialog-body">
            <p>
              Apps using this name will lose the route. Existing permission
              rules will still apply if the name is reused.
            </p>
            {changed && <p>Your unsaved edits will also be discarded.</p>}
            <RouteImpact config={config} route={baseline} topology={topology} />
          </div>
          <footer>
            <button disabled={busy} onClick={() => setConfirmRemoval(false)}>
              Keep route
            </button>
            <button className="danger" disabled={busy} onClick={removeRoute}>
              {busy ? "Removing…" : "Confirm removal"}
            </button>
          </footer>
        </Dialog>
      )}
    </>
  );
}

function RouteImpact({
  config,
  route,
  topology,
}: {
  config: Config;
  route: Route;
  topology?: RouteMap;
}) {
  // The server evaluates route patterns. Account levels have no preview
  // edges, so flag custom patterns for review rather than guessing a match.
  const affected = new Set<string>();
  const possible = new Set<string>();
  for (const rule of [...config.clients, ...config.account_levels]) {
    const isPolicy = "enabled" in rule;
    const label = (isPolicy ? "Policy · " : "Account level · ") + rule.name;
    if (isPolicy && topology?.policy_routes) {
      const matches = topology.policy_routes.some(
        (edge) => edge.route_id === route.id && edge.policy_id === rule.id,
      );
      if (matches) affected.add(label);
      continue;
    }
    for (const pattern of rule.route_names) {
      if (pattern === route.name || pattern === "*") {
        affected.add(label);
        possible.delete(label);
        break;
      }
      if (/[*?[]/.test(pattern)) possible.add(label);
    }
  }
  return (
    <>
      <h3>Access rules that include this route</h3>
      <p>
        {Array.from(affected).join(", ") || "No matching named rules found."}
      </p>
      {possible.size > 0 && (
        <p>Check custom patterns in {Array.from(possible).join(", ")}.</p>
      )}
    </>
  );
}
