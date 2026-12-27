import { DiscoveryPreview } from "../settings/ChangePreview";
import { useDraftGuard } from "../draftGuard";
import { Check, Save } from "lucide-react";
import { useState } from "react";
import { Field, ListInput, Select, Switch } from "../components";
import { requireUnchanged, sameRecord } from "../editor-state";
import type { Config, Discovery } from "../types";
import { SavedDiscovery } from "../settings/SettingsSummary";

type SaveConfig = (config: Config) => Promise<Config>;
export function DiscoveryEditor({
  config,
  save,
  focusTargets = false,
}: {
  config: Config;
  save: SaveConfig;
  focusTargets?: boolean;
}) {
  const [draft, set] = useState<Discovery>(config.discovery),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const [baseline, setBaseline] = useState(config.discovery);
  const [busy, setBusy] = useState(false);
  const changed = !sameRecord(baseline, draft);
  useDraftGuard(changed);
  return (
    <form
      className="settings-form"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          requireUnchanged(baseline, config.discovery, "discovery policy");
          if (busy) return;
          if (
            draft.inspect_all_open_ports &&
            !baseline.inspect_all_open_ports &&
            !window.confirm(
              "Send HTTP requests to every open port in scope? This can affect printers and other services.",
            )
          )
            return;
          if (
            draft.auto_register &&
            !baseline.auto_register &&
            !window.confirm(
              "Automatically connect recognized engines in this scope? They may receive requests without further review.",
            )
          )
            return;
          setBusy(true);
          const result = await save({ ...config, discovery: draft });
          setBaseline(result.discovery);
          set(result.discovery);
          setError("");
          setSaved(true);
        } catch (err) {
          setError(String(err instanceof Error ? err.message : err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <SavedDiscovery config={config} />

      <div className="setting-row">
        <div>
          <strong>Automatic discovery</strong>
          <p>Continuously look for new engines inside the configured scope.</p>
        </div>
        <Switch
          label="Automatic discovery"
          checked={draft.enabled}
          onChange={() => set({ ...draft, enabled: !draft.enabled })}
        />
      </div>
      <Field
        label="Where to look"
        hint="Start with one server you manage. Enter a hostname or IP address without a port or URL, or a network range. Separate entries with commas. For a fixed destination, use an IP address because hostnames can change."
      >
        <ListInput
          autoFocus={focusTargets}
          aria-label="Where to look"
          placeholder="Add a host or a network range"
          values={draft.targets}
          onValues={(targets) => set({ ...draft, targets })}
        />
      </Field>
      <Field
        label="TCP port coverage"
        hint="The program checks every TCP port in this range. HTTP inspection is controlled separately below. Use 1-65535 for full coverage."
      >
        <input
          value={draft.port_range}
          onChange={(e) => set({ ...draft, port_range: e.target.value })}
          placeholder="8000-8100"
        />
      </Field>
      <Field label="Scanner">
        <Select
          value={draft.scanner}
          onChange={(scanner) =>
            set({ ...draft, scanner: scanner as Discovery["scanner"] })
          }
        >
          <option value="connect">Portable TCP connections</option>
          <option value="nmap">Nmap adapter (installed separately)</option>
        </Select>
      </Field>
      <div className="setting-row">
        <div>
          <strong>Inspect all open ports as HTTP</strong>
          <p>
            Send HTTP and HTTPS catalog requests to every open port. Enable only
            for a scope whose services can safely receive HTTP requests.
            Requests include metadata POSTs where supported and can have side
            effects on printers and other non-HTTP services.
          </p>
        </div>
        <Switch
          label="Inspect all open ports as HTTP"
          checked={draft.inspect_all_open_ports}
          onChange={() =>
            set({
              ...draft,
              inspect_all_open_ports: !draft.inspect_all_open_ports,
            })
          }
        />
      </div>
      {!draft.inspect_all_open_ports && (
        <Field
          label="Ports approved for HTTP inspection"
          hint="These ports are always included in the TCP scan, then HTTP-inspected. Defaults cover common serving ports such as Ollama 11434 and vLLM 8888, even when the range above is 8000-8100."
        >
          <ListInput
            values={draft.http_ports}
            onValues={(ports) =>
              set({ ...draft, http_ports: ports.map(Number) })
            }
          />
        </Field>
      )}
      <div className="setting-row">
        <div>
          <strong>Include router-local listeners</strong>
          <p>
            Inventory loopback listeners using the optional discovery package.
            HTTP inspection follows the same policy.
          </p>
        </div>
        <Switch
          label="Include router-local listeners"
          checked={draft.include_loopback}
          onChange={() =>
            set({ ...draft, include_loopback: !draft.include_loopback })
          }
        />
      </div>
      <details className="advanced">
        <summary>Scan limits and caller history</summary>
        <Field
          label="Maximum addresses per sweep"
          hint="Increase this budget to cover a larger network. Exceeding it reports an error and performs no scan."
        >
          <input
            type="number"
            min="1"
            value={draft.max_addresses}
            onChange={(e) =>
              set({ ...draft, max_addresses: Number(e.target.value) })
            }
          />
        </Field>
        <div className="field-pair">
          <Field
            label="Caller retention (days)"
            hint="How long a source stays on the Callers page after its last request. Lowering this removes departed hosts from the list."
          >
            <input
              type="number"
              min="1"
              max="365"
              value={draft.caller_retention_days}
              onChange={(e) =>
                set({ ...draft, caller_retention_days: Number(e.target.value) })
              }
            />
          </Field>
          <Field
            label="Maximum caller rows"
            hint="The hard ceiling on stored caller rows. The most recent are kept and older rows are trimmed first."
          >
            <input
              type="number"
              min="10"
              max="100000"
              value={draft.caller_row_limit}
              onChange={(e) =>
                set({ ...draft, caller_row_limit: Number(e.target.value) })
              }
            />
          </Field>
        </div>
      </details>
      <div className="setting-row">
        <div>
          <strong>Register discovered engines</strong>
          <p>
            Trust discovered serving endpoints in this scope to receive
            requests. Caller allowlists still apply. Enable only for a network
            you trust.
          </p>
        </div>
        <Switch
          label="Register discovered engines"
          checked={draft.auto_register}
          onChange={() =>
            set({ ...draft, auto_register: !draft.auto_register })
          }
        />
      </div>
      <div className="setting-row">
        <div>
          <strong>Listen for network announcements</strong>
          <p>
            Listen only for model-serving announcements inside the same scope.
            Requires the optional discovery package.
          </p>
        </div>
        <Switch
          label="Listen for network announcements"
          checked={draft.mdns}
          onChange={() => set({ ...draft, mdns: !draft.mdns })}
        />
      </div>
      <details className="advanced">
        <summary>Excluded endpoints</summary>
        <p className="hint">
          Removed engines stay excluded from automatic discovery. Clear an
          endpoint to allow it to return.
        </p>
        <ListInput
          aria-label="Excluded endpoints"
          values={draft.ignored_urls}
          onValues={(ignored_urls) => set({ ...draft, ignored_urls })}
        />
      </details>
      <div className="field-pair">
        <Field label="Network sweep interval (seconds)">
          <input
            type="number"
            min="60"
            value={draft.network_interval_seconds}
            onChange={(e) =>
              set({
                ...draft,
                network_interval_seconds: Number(e.target.value),
              })
            }
          />
        </Field>
        <Field label="Maximum connection attempts or packets per second">
          <input
            type="number"
            min="10"
            max="10000"
            value={draft.packets_per_second}
            onChange={(e) =>
              set({ ...draft, packets_per_second: Number(e.target.value) })
            }
          />
        </Field>
      </div>
      <details className="advanced">
        <summary>Discovery timing</summary>
        <div className="field-pair">
          <Field label="Registration check interval (seconds)">
            <input
              type="number"
              min="5"
              value={draft.interval_seconds}
              onChange={(e) =>
                set({ ...draft, interval_seconds: Number(e.target.value) })
              }
            />
          </Field>
          <Field label="Catalog refresh (seconds)">
            <input
              type="number"
              min="2"
              value={draft.refresh_seconds}
              onChange={(e) =>
                set({ ...draft, refresh_seconds: Number(e.target.value) })
              }
            />
          </Field>
        </div>
        <Field label="Observation expiry (seconds)">
          <input
            type="number"
            min="5"
            value={draft.stale_seconds}
            onChange={(e) =>
              set({ ...draft, stale_seconds: Number(e.target.value) })
            }
          />
        </Field>
      </details>
      {changed && <DiscoveryPreview saved={baseline} draft={draft} />}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <footer>
        {saved && sameRecord(baseline, draft) && (
          <span className="saved" role="status">
            <Check size={15} />
            Discovery settings saved. Return to Network to discover servers.
          </span>
        )}
        <button className="primary" disabled={busy}>
          <Save size={15} />
          {busy ? "Saving…" : "Save discovery"}
        </button>
      </footer>
    </form>
  );
}
