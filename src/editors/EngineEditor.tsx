import { Cloud, HardDrive, Plus, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";
import { api, post } from "../api";
import {
  Choice,
  Dialog,
  Field,
  ListInput,
  Select,
  toggle,
} from "../components";
import { useDraftGuard } from "../draftGuard";
import { requireUnchanged, sameRecord } from "../editor-state";
import type { Config, Engine, Model, State } from "../types";
import { catalogHelp, engineUrls } from "../engine-addresses";

import { mediaOperations } from "../mediaOperations";
import { MediaCatalog } from "./MediaCatalog";

const capabilities = [
  { id: "text", label: "Text" },
  { id: "tools", label: "Tools" },
  { id: "vision", label: "Read images" },
  { id: "streaming", label: "Streaming" },
  { id: "video", label: "Read video" },
  { id: "coding", label: "Coding" },
  { id: "reasoning", label: "Reasoning" },
  ...mediaOperations,
];

function clearResale(engine: Engine): Engine {
  if (!engine.resale_agreement && !engine.resale_models?.length) return engine;
  return { ...engine, resale_agreement: "", resale_models: [] };
}

function mappingRows(engine: Engine) {
  const rows = [];
  for (const [field, values] of Object.entries(engine.value_mappings)) {
    for (const [from, to] of Object.entries(values)) {
      rows.push({ field, from, to });
    }
  }
  return rows;
}

type SaveConfig = (config: Config) => Promise<Config>;
export function EngineEditor({
  initial,
  hasCredential,
  models,
  config,
  save,
  onClose,
}: {
  initial: Engine;
  hasCredential?: boolean;
  models: Model[];
  config: Config;
  save: SaveConfig;
  onClose: () => void;
}) {
  const [draft, set] = useState(initial),
    [key, setKey] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const exists = config.engines.some((e) => e.id === draft.id);
  const [baseline, setBaseline] = useState(
    config.engines.find((e) => e.id === initial.id),
  );
  const [selectingModels, setSelectingModels] = useState(
    initial.kind === "cloud" &&
      initial.model_patterns.length === 0 &&
      models.length > 0,
  );
  const [catalog, setCatalog] = useState(models);
  const [modelSearch, setModelSearch] = useState("");
  const [mappings, setMappings] = useState(() => mappingRows(initial));
  const original = baseline ?? initial;
  const dirty =
    Boolean(key) ||
    !sameRecord(draft, original) ||
    !sameRecord(mappings, mappingRows(original));
  useDraftGuard(dirty);
  const changedUrl = baseline && draft.base_url !== baseline.base_url;
  const changedProvider =
    baseline &&
    (changedUrl ||
      !sameRecord(baseline.aliases, draft.aliases) ||
      baseline.kind !== draft.kind ||
      baseline.credential_type !== draft.credential_type);
  function cancel() {
    if (busy) return;
    if (dirty && !window.confirm("Discard unsaved engine changes?")) return;
    onClose();
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (draft.fixed_catalog && !Object.keys(draft.model_settings).length) {
      setError("Add at least one media model before saving.");
      return;
    }
    if (
      hasCredential &&
      changedUrl &&
      !window.confirm(
        `The router will send the existing provider credential to ${draft.base_url} when checking this address. Continue only if this is the same trusted provider.`,
      )
    )
      return;
    if (
      hasCredential &&
      key &&
      !window.confirm(
        `Replace the saved credential for ${original.name}? All apps using this engine will use the new credential.`,
      )
    )
      return;
    if (
      hasCredential &&
      draft.credential_type !== original.credential_type &&
      !key
    ) {
      setError("Enter the new credential when changing the credential type.");
      return;
    }
    setBusy(true);
    setError("");
    let savedSettings = false;
    try {
      const value_mappings: Engine["value_mappings"] = {};
      for (const row of mappings) {
        if (row.field && row.from)
          (value_mappings[row.field] ??= {})[row.from] = row.to;
      }
      const index = config.engines.findIndex(
        (engine) => engine.id === draft.id,
      );
      requireUnchanged(baseline, config.engines[index], "engine");
      const updated = { ...draft, value_mappings };
      if (baseline && draft.name !== baseline.name)
        updated.name_source = "operator";
      // Ordered routes can depend on the order of the saved engines.
      const engines = [...config.engines];
      if (index < 0) engines.push(updated);
      else engines[index] = updated;
      const saved = await save({ ...config, engines });
      const savedEngine = saved.engines.find(
        (engine) => engine.id === draft.id,
      )!;
      savedSettings = true;
      setBaseline(savedEngine);
      set(savedEngine);
      setMappings(mappingRows(savedEngine));
      if (key) {
        await api(`/api/v1/engines/${draft.id}/credential`, {
          method: "PUT",
          body: JSON.stringify({ key, type: draft.credential_type }),
        });
        setKey("");
      } else if (sameRecord(baseline, savedEngine)) {
        // Changed engines and credential updates already trigger a catalog probe.
        await post(`/api/v1/engines/${draft.id}/refresh`);
      }
      const latest = await api<State>("/api/v1/state");
      const view = latest.engines.find((engine) => engine.id === draft.id);
      if (!view) throw new Error("Reopen the engine to verify its connection.");
      if (view.error || view.status === "offline" || view.status === "stale") {
        setSelectingModels(false);
        setError(
          `Settings saved. ${view.error || "No current model list"}. ${catalogHelp(view.error)}`,
        );
        return;
      }
      if (draft.kind === "cloud" && !draft.model_patterns.length) {
        setCatalog(view.models);
        setSelectingModels(true);
      } else {
        onClose();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(savedSettings ? `Engine settings saved. ${message}` : message);
    } finally {
      setBusy(false);
    }
  }
  if (selectingModels)
    return (
      <Dialog title="Choose provider models" onClose={cancel}>
        <form onSubmit={submit} className="engine-editor" inert={busy}>
          <p className="hint">
            Choose the models this provider may serve. The catalog refreshes
            automatically; only matching models become routing candidates.
          </p>
          <Field label="Search the live catalog">
            <input
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
              placeholder="Find a model"
            />
          </Field>
          <div className="provider-models">
            {catalog
              .filter((m) =>
                m.id.toLowerCase().includes(modelSearch.toLowerCase()),
              )
              .map((m) => (
                <Choice
                  key={m.id}
                  checked={draft.model_patterns.includes(m.id)}
                  onClick={() =>
                    set({
                      ...draft,
                      model_patterns: toggle(draft.model_patterns, m.id),
                    })
                  }
                >
                  {m.id}
                </Choice>
              ))}
          </div>
          {!catalog.length && (
            <p className="hint">
              The endpoint has not returned a usable catalog. Check its address
              and provider key in engine settings.
            </p>
          )}
          <Field
            label="Model names or patterns"
            hint="A pattern such as family-* can follow future versions. Use * only when every advertised model is suitable for chat."
          >
            <ListInput
              values={draft.model_patterns}
              onValues={(model_patterns) => set({ ...draft, model_patterns })}
            />
          </Field>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button
              type="button"
              className="subtle"
              onClick={() => setSelectingModels(false)}
            >
              Engine settings
            </button>
            <button
              className="primary"
              disabled={busy || !draft.model_patterns.length}
            >
              {busy ? "Saving…" : "Use selected models"}
            </button>
          </footer>
        </form>
      </Dialog>
    );
  return (
    <Dialog
      title={exists ? "Engine settings" : "Connect an engine"}
      onClose={cancel}
    >
      <form onSubmit={submit} className="engine-editor" inert={busy}>
        <div className="segmented">
          <button
            type="button"
            className={draft.kind === "local" ? "active" : ""}
            onClick={() =>
              draft.kind !== "local" &&
              set({
                ...clearResale(draft),
                kind: "local",
                model_patterns: ["*"],
                unsupported_parameters: [],
              })
            }
          >
            <HardDrive size={17} />
            Local engine
          </button>
          <button
            type="button"
            className={draft.kind === "cloud" ? "active" : ""}
            onClick={() =>
              draft.kind !== "cloud" &&
              set({
                ...clearResale(draft),
                kind: "cloud",
                fixed_catalog: false,
                model_settings: draft.fixed_catalog ? {} : draft.model_settings,
                model_patterns: [],
                unsupported_parameters: ["chat_template_kwargs"],
              })
            }
          >
            <Cloud size={17} />
            Cloud provider
          </button>
        </div>
        <Field label="Name">
          <input
            autoFocus
            required
            placeholder={
              draft.kind === "local" ? "Name this engine" : "Name this provider"
            }
            value={draft.name}
            onChange={(e) => set({ ...draft, name: e.target.value })}
          />
        </Field>
        <Field
          label="Preferred URL"
          hint="Enter the server’s API base URL, usually ending in /v1. Leave off /models and /chat/completions."
        >
          <input
            type="url"
            required
            placeholder={
              draft.kind === "local"
                ? "http://server.example:8000/v1"
                : "https://provider.example/v1"
            }
            value={draft.base_url}
            onChange={(e) =>
              set({ ...clearResale(draft), base_url: e.target.value })
            }
          />
        </Field>
        {baseline && changedUrl && (
          <Choice
            checked={draft.aliases.includes(baseline.base_url)}
            onClick={() =>
              set({
                ...draft,
                aliases: toggle(draft.aliases, baseline.base_url),
              })
            }
          >
            Keep {baseline.base_url} as another address for this API
          </Choice>
        )}
        <details className="advanced" open={!!baseline?.aliases.length}>
          <summary>Other addresses for the same server</summary>
          {baseline && !!baseline.aliases.length && (
            <Field
              label="Choose a saved address"
              hint="Switching keeps the previous address. To correct a mistake, type the new URL above."
            >
              <Select
                value={draft.base_url}
                onChange={(base_url) => {
                  const aliases = new Set(draft.aliases);
                  aliases.add(baseline.base_url);
                  aliases.delete(base_url);
                  set({
                    ...clearResale(draft),
                    base_url,
                    aliases: [...aliases],
                  });
                }}
              >
                {!engineUrls(baseline).includes(draft.base_url) && (
                  <option>{draft.base_url}</option>
                )}
                {engineUrls(baseline).map((url) => (
                  <option key={url}>{url}</option>
                ))}
              </Select>
            </Field>
          )}
          <Field
            label="Other addresses for this API"
            hint="Saved aliases prevent duplicate engines on rediscovery. Include only URLs serving this same complete API."
          >
            <ListInput
              values={draft.aliases || []}
              onValues={(aliases) => set({ ...clearResale(draft), aliases })}
              placeholder="Additional LAN, VPN or DNS URLs"
            />
          </Field>
        </details>
        <Field label="Credential type">
          <Select
            value={draft.credential_type}
            onChange={(value) =>
              set({
                ...clearResale(draft),
                credential_type: value as Engine["credential_type"],
              })
            }
          >
            <option value="static">API key</option>
            <option value="xai_oauth">xAI / Grok OAuth</option>
            <option value="codex_oauth">Codex OAuth</option>
          </Select>
        </Field>
        <Field
          label={
            hasCredential
              ? "Replace provider credential (optional)"
              : "Provider credential (if required)"
          }
          hint="Use the model server’s own credential. Leave blank for a server with no authentication."
        >
          <input
            type="password"
            autoComplete="new-password"
            value={key}
            onChange={(e) => {
              if (!key && e.target.value) set(clearResale(draft));
              setKey(e.target.value);
            }}
            placeholder={
              draft.credential_type === "static"
                ? hasCredential
                  ? "Leave blank to keep the saved key"
                  : "Provider API key"
                : "OAuth refresh token"
            }
          />
        </Field>
        {draft.kind === "cloud" &&
          draft.protocol === "openai" &&
          (draft.credential_type !== "static" ? (
            <p className="hint">
              OAuth connections are unavailable for billed traffic.
            </p>
          ) : key || changedProvider ? (
            <p className="hint">
              Provider changes clear resale approval. Save first, then reopen
              Engine settings to approve specific models for billed accounts.
            </p>
          ) : (
            <details
              className="advanced"
              open={!!draft.resale_agreement || !!draft.resale_models?.length}
            >
              <summary>
                Resale for billed accounts ·{" "}
                {draft.resale_models?.length
                  ? draft.resale_models.length +
                    (draft.resale_models.length === 1 ? " model" : " models")
                  : "Off"}
              </summary>
              <p className="hint">
                Only approve models your provider agreement explicitly permits
                you to resell. You verify the terms. A saved API key, agreement
                and matching ID are required for billed requests. Personal use
                stays separate.
              </p>
              <Field
                label="Resale agreement URL"
                hint="Use HTTPS without credentials or query parameters. Changing the provider URL or credential clears approval."
              >
                <input
                  type="url"
                  aria-label="Resale agreement URL"
                  pattern="https://.+"
                  required={!!draft.resale_models?.length}
                  maxLength={2048}
                  placeholder="https://provider.example/terms"
                  value={draft.resale_agreement ?? ""}
                  onChange={(e) =>
                    set({ ...draft, resale_agreement: e.target.value })
                  }
                />
              </Field>
              <Field
                label="Approved model IDs"
                hint="Separate exact model IDs with commas. Leave blank to keep resale off."
              >
                <ListInput
                  aria-label="Approved model IDs"
                  values={draft.resale_models ?? []}
                  onValues={(resale_models) => set({ ...draft, resale_models })}
                  placeholder="Exact IDs only, no wildcards"
                />
              </Field>
            </details>
          ))}
        {draft.kind === "local" && draft.protocol === "openai" && (
          <MediaCatalog engine={draft} update={set} />
        )}
        <details className="advanced">
          <summary>
            <SlidersHorizontal size={15} />
            Engine capabilities and limits
          </summary>
          {!draft.fixed_catalog && (
            <>
              <p className="hint">
                Select capabilities common to all models. Set specialties under
                Individual models. Reading an image and generating one are
                separate operations.
              </p>
              <Field label="Catalog protocol">
                <select
                  value={draft.catalog_protocol}
                  onChange={(e) =>
                    set({
                      ...draft,
                      catalog_protocol: e.target
                        .value as Engine["catalog_protocol"],
                    })
                  }
                >
                  <option value="openai">OpenAI compatible</option>
                  <option value="ollama">Ollama native catalog</option>
                </select>
              </Field>
              <div className="choice-line">
                {capabilities.map(({ id: cap, label }) => (
                  <Choice
                    key={cap}
                    checked={draft.capabilities.includes(cap)}
                    onClick={() =>
                      set({
                        ...draft,
                        capabilities: toggle(draft.capabilities, cap),
                      })
                    }
                  >
                    {label}
                  </Choice>
                ))}
              </div>
            </>
          )}
          <div className="field-pair">
            <Field label="Concurrent requests">
              <input
                type="number"
                min="1"
                value={draft.max_inflight}
                onChange={(e) =>
                  set({ ...draft, max_inflight: Number(e.target.value) })
                }
              />
            </Field>
            <Field label="Response timeout (seconds)">
              <input
                type="number"
                min="1"
                value={draft.timeout_seconds}
                onChange={(e) =>
                  set({ ...draft, timeout_seconds: Number(e.target.value) })
                }
              />
            </Field>
          </div>
          <Field label="Maximum response size (MiB)">
            <input
              type="number"
              min="1"
              max="512"
              value={draft.max_response_bytes / 1048576}
              onChange={(e) =>
                set({
                  ...draft,
                  max_response_bytes: Number(e.target.value) * 1048576,
                })
              }
            />
          </Field>
          <div className="field-pair">
            <Field label="Failure cooldown (seconds)">
              <input
                type="number"
                min="0"
                max="300"
                value={draft.failure_cooldown_seconds}
                onChange={(e) =>
                  set({
                    ...draft,
                    failure_cooldown_seconds: Number(e.target.value),
                  })
                }
              />
            </Field>
            <Field label="Rate limit cooldown (seconds)">
              <input
                type="number"
                min="0"
                max="300"
                value={draft.rate_limit_cooldown_seconds}
                onChange={(e) =>
                  set({
                    ...draft,
                    rate_limit_cooldown_seconds: Number(e.target.value),
                  })
                }
              />
            </Field>
          </div>

          <Field
            label="Tags"
            hint="Use tags to select changing groups of engines in a route."
          >
            <ListInput
              values={draft.tags}
              onValues={(values) => set({ ...draft, tags: values })}
            />
          </Field>
          <Field
            label="Member hosts"
            hint="Optional. A distributed engine remains one serving endpoint."
          >
            <ListInput
              values={draft.members}
              onValues={(values) => set({ ...draft, members: values })}
            />
          </Field>
        </details>
        {!draft.fixed_catalog && models.length > 0 && (
          <details className="advanced">
            <summary>Individual models</summary>
            <p className="hint">
              These models come from the server. Override capabilities here. The
              engine card shows availability for new requests.
            </p>
            {models.map((m) => {
              const settings = draft.model_settings[m.id] || {
                capabilities: m.capabilities,
                context_length: m.context_length,
              };
              return (
                <div className="model-override" key={m.id}>
                  <div>
                    <strong>{m.id}</strong>
                    <span className="tag">
                      {m.enabled === false
                        ? "Excluded or unavailable"
                        : "Listed"}
                    </span>
                  </div>
                  <div className="choice-line">
                    {capabilities.map(({ id: cap, label }) => (
                      <Choice
                        key={cap}
                        checked={settings.capabilities.includes(cap)}
                        onClick={() =>
                          set({
                            ...draft,
                            model_settings: {
                              ...draft.model_settings,
                              [m.id]: {
                                ...settings,
                                capabilities: toggle(
                                  settings.capabilities,
                                  cap,
                                ),
                              },
                            },
                          })
                        }
                      >
                        {label}
                      </Choice>
                    ))}
                  </div>
                </div>
              );
            })}
          </details>
        )}
        {draft.kind === "cloud" && (
          <section className="permission-group">
            <h3>Exposed models</h3>
            <p className="hint">
              {draft.model_patterns.length
                ? draft.model_patterns.join(", ")
                : "Choose models after connecting this provider."}
            </p>
            {models.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCatalog(models);
                  setSelectingModels(true);
                }}
              >
                Choose models
              </button>
            )}
          </section>
        )}
        <details className="advanced">
          <summary>Unsupported request options</summary>
          <Field
            label="Options this engine does not accept"
            hint="Explicit caller options on this list exclude this engine. Optional route defaults on this list are skipped and recorded in the decision."
          >
            <ListInput
              values={draft.unsupported_parameters}
              onValues={(unsupported_parameters) =>
                set({ ...draft, unsupported_parameters })
              }
            />
          </Field>
        </details>
        <details className="advanced">
          <summary>Request value translations</summary>
          <p className="hint">
            Translate a caller's option value to the value this engine accepts.
          </p>
          {mappings.map((row, i) => (
            <div className="mapping-row" key={i}>
              {(["field", "from", "to"] as const).map((k) => (
                <input
                  aria-label={`Translation ${i + 1} ${k}`}
                  key={k}
                  placeholder={
                    k === "field"
                      ? "Option"
                      : k === "from"
                        ? "Caller value"
                        : "Engine value"
                  }
                  value={row[k]}
                  onChange={(e) =>
                    setMappings(
                      mappings.map((r, n) =>
                        n === i ? { ...r, [k]: e.target.value } : r,
                      ),
                    )
                  }
                />
              ))}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove translation ${i + 1}`}
                onClick={() => setMappings(mappings.filter((_, n) => n !== i))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
          <button
            className="text-button"
            type="button"
            onClick={() =>
              setMappings([...mappings, { field: "", from: "", to: "" }])
            }
          >
            <Plus size={14} />
            Add translation
          </button>
        </details>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer>
          <button
            type="button"
            className="subtle"
            onClick={cancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "Connecting…" : exists ? "Save changes" : "Connect engine"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
