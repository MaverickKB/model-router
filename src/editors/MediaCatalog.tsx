import { useState } from "react";
import { Choice, Field, Switch, toggle } from "../components";
import { mediaOperations } from "../mediaOperations";
import type { Engine } from "../types";

export function MediaCatalog({
  engine,
  update,
}: {
  engine: Engine;
  update: (next: Engine) => void;
}) {
  const [name, setName] = useState("");
  const [operations, setOperations] = useState<string[]>([]);
  const models = engine.model_settings;
  const id = name.trim();
  const duplicate = Object.hasOwn(models, id);
  function changeMode() {
    if (
      Object.keys(models).length &&
      !window.confirm(
        "Switch catalogs? Saving will clear this engine’s individual model settings.",
      )
    )
      return;
    update({
      ...engine,
      model_settings: {},
      fixed_catalog: !engine.fixed_catalog,
    });
    setName("");
    setOperations([]);
  }
  function addModel() {
    update({
      ...engine,
      model_settings: {
        ...models,
        [id]: { capabilities: operations, context_length: null },
      },
    });
    setName("");
    setOperations([]);
  }
  function removeModel(model: string) {
    const updated = { ...models };
    delete updated[model];
    update({ ...engine, model_settings: updated });
  }
  return (
    <>
      <div className="setting-row">
        <div>
          <strong>List local media models manually</strong>
          <p>For OpenAI-compatible media servers without a /models endpoint.</p>
        </div>
        <Switch
          label="List local media models manually"
          checked={!!engine.fixed_catalog}
          onChange={changeMode}
        />
      </div>
      {engine.fixed_catalog && (
        <section className="permission-group">
          <h3>Local media models</h3>
          <p className="hint">
            Add each model ID with its supported operations. The router checks
            each endpoint with OPTIONS.
          </p>
          {Object.entries(models).map(([model, settings]) => (
            <div className="setting-row" key={model}>
              <div>
                <strong>{model}</strong>
                <p>
                  {mediaOperations
                    .filter((op) => settings.capabilities.includes(op.id))
                    .map((op) => op.label)
                    .join(", ")}
                </p>
              </div>
              <button
                type="button"
                aria-label={"Remove " + model}
                onClick={() => removeModel(model)}
              >
                Remove
              </button>
            </div>
          ))}
          <Field label="Media model ID">
            <input
              maxLength={1024}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Exact name accepted by the server"
            />
          </Field>
          {duplicate && (
            <p className="hint">
              Already listed. Remove it above to replace its operations.
            </p>
          )}
          <div className="choice-line">
            {mediaOperations.map((op) => (
              <Choice
                key={op.id}
                checked={operations.includes(op.id)}
                onClick={() => setOperations(toggle(operations, op.id))}
              >
                {op.label} · {op.path}
              </Choice>
            ))}
          </div>
          <button
            type="button"
            disabled={!id || duplicate || !operations.length}
            onClick={addModel}
          >
            Add media model
          </button>
        </section>
      )}
    </>
  );
}
