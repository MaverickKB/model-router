import { useDraftGuard } from "../draftGuard";
import { Check, Plus, Save, Trash2 } from "lucide-react";
import { useState } from "react";
import { requireUnchanged, sameRecord } from "../editor-state";
import type { Config, ModelPrice } from "../types";

function newPrice(): ModelPrice {
  return {
    model_pattern: "",
    prompt_per_million: 0,
    completion_per_million: 0,
    currency: "USD",
  };
}

function updatePrice(
  prices: ModelPrice[],
  index: number,
  field: keyof ModelPrice,
  value: string | number,
): ModelPrice[] {
  const next = [];
  for (let i = 0; i < prices.length; i++) {
    if (i === index) {
      next.push({ ...prices[i], [field]: value });
    } else {
      next.push(prices[i]);
    }
  }
  return next;
}

function removePrice(prices: ModelPrice[], index: number): ModelPrice[] {
  const next = [];
  for (let i = 0; i < prices.length; i++) {
    if (i !== index) next.push(prices[i]);
  }
  return next;
}

export function BillingSettings({
  config,
  save,
}: {
  config: Config;
  save: (config: Config) => Promise<Config>;
}) {
  const [draft, setDraft] = useState<ModelPrice[]>(config.pricing);
  const [baseline, setBaseline] = useState<ModelPrice[]>(config.pricing);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const changed = !sameRecord(baseline, draft);
  useDraftGuard(changed);

  function setPrices(prices: ModelPrice[]) {
    setDraft(prices);
    setSaved(false);
  }

  return (
    <section aria-labelledby="billing-heading" className="billing-settings">
      <div className="section-row">
        <div>
          <h3 id="billing-heading">Model prices</h3>
          <p className="hint">
            Prices turn recorded token counts into an estimated charge on the
            Usage page and in the portal. They never block a request and never
            change routing. A pattern such as <code>DeepSeek-*</code> matches
            any model name that fits; an exact name wins over a pattern.
          </p>
        </div>
        <button type="button" onClick={() => setPrices([...draft, newPrice()])}>
          <Plus size={15} />
          Add price
        </button>
      </div>
      <form
        className="settings-form"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            requireUnchanged(baseline, config.pricing, "prices");
            const result = await save({ ...config, pricing: draft });
            setDraft(result.pricing);
            setBaseline(result.pricing);
            setSaved(true);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {draft.length === 0 && (
          <p className="hint">
            No prices yet. Usage still counts tokens; charges show as a dash.
          </p>
        )}
        {draft.length > 0 && (
          <table className="price-table">
            <thead>
              <tr>
                <th>Model or pattern</th>
                <th>Prompt per 1M</th>
                <th>Completion per 1M</th>
                <th>Currency</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {draft.map((price, index) => (
                <tr key={index}>
                  <td data-label="Model or pattern">
                    <input
                      aria-label="Model or pattern"
                      value={price.model_pattern}
                      placeholder="DeepSeek-*"
                      onChange={(event) =>
                        setPrices(
                          updatePrice(
                            draft,
                            index,
                            "model_pattern",
                            event.target.value,
                          ),
                        )
                      }
                      required
                    />
                  </td>
                  <td data-label="Prompt per 1M">
                    <input
                      type="number"
                      min="0"
                      step="0.000001"
                      aria-label="Prompt per 1M"
                      value={price.prompt_per_million}
                      onChange={(event) =>
                        setPrices(
                          updatePrice(
                            draft,
                            index,
                            "prompt_per_million",
                            Number(event.target.value),
                          ),
                        )
                      }
                      required
                    />
                  </td>
                  <td data-label="Completion per 1M">
                    <input
                      type="number"
                      min="0"
                      step="0.000001"
                      aria-label="Completion per 1M"
                      value={price.completion_per_million}
                      onChange={(event) =>
                        setPrices(
                          updatePrice(
                            draft,
                            index,
                            "completion_per_million",
                            Number(event.target.value),
                          ),
                        )
                      }
                      required
                    />
                  </td>
                  <td data-label="Currency">
                    <input
                      aria-label="Currency"
                      value={price.currency}
                      maxLength={8}
                      onChange={(event) =>
                        setPrices(
                          updatePrice(
                            draft,
                            index,
                            "currency",
                            event.target.value,
                          ),
                        )
                      }
                      required
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="subtle"
                      aria-label={`Remove price ${index + 1}`}
                      onClick={() => setPrices(removePrice(draft, index))}
                    >
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {changed && (
          <p className="hint" role="status">
            Changes below are not active until saved.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          {saved && !changed && (
            <span className="saved" role="status">
              <Check size={15} />
              Prices saved
            </span>
          )}
          <button className="primary" disabled={busy}>
            <Save size={15} />
            {busy ? "Saving…" : "Save prices"}
          </button>
        </footer>
      </form>
    </section>
  );
}
