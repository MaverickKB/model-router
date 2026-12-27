import { Plus } from "lucide-react";
import { useState } from "react";
import { plural } from "../components";
import type { AccountSummary, Config } from "../types";
import { AccountDetail } from "./AccountDetail";
import { CreateAccountDialog } from "./CreateAccountDialog";
import { UsageMeter } from "./UsageMeter";

const dot = (status: AccountSummary["status"]) =>
  status === "active"
    ? "available"
    : status === "pending"
      ? "waiting"
      : "disabled";

export function AccountsTable({
  automatic = false,
  config,
  accounts,
  reload,
  error,
}: {
  automatic?: boolean;
  config: Config;
  accounts: AccountSummary[];
  reload: () => Promise<void>;
  error: string;
}) {
  const [search, setSearch] = useState("");
  const canInvite = config.account_levels.some((level) => !level.closed_to_new);
  const query = search.toLowerCase().trim();
  const matches = accounts.filter(
    (account) =>
      account.username.toLowerCase().includes(query) ||
      account.name.toLowerCase().includes(query) ||
      account.email?.toLowerCase().includes(query),
  );
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = accounts.find((a) => a.id === selectedId);
  const levelName = (id: string) =>
    config.account_levels.find((l) => l.id === id)?.name || "Level removed";
  return (
    <section aria-labelledby="accounts-list-heading">
      <div className="section-row">
        <div>
          <h3 id="accounts-list-heading">User administration</h3>
          <p className="hint">
            Invitation only. Choose a level for each person and share the
            one-time link privately. Open a user to reset their password, revoke
            keys or suspend access.
          </p>
        </div>
        <button
          type="button"
          disabled={!canInvite}
          onClick={() => setCreating(true)}
        >
          <Plus size={15} />
          Invite user
        </button>
      </div>
      {!canInvite && config.account_levels.length > 0 && (
        <p className="hint">
          All levels are closed to new members. Add or reopen a level below to
          invite someone.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {accounts.length > 0 && (
        <label className="field">
          <span>Find a user</span>
          <input
            type="search"
            value={search}
            placeholder="Name, username or email"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      )}
      {accounts.length > 0 && matches.length === 0 && (
        <p>No users match this search.</p>
      )}
      {accounts.length ? (
        <div className="account-rows">
          {matches.map((account) => (
            <button
              type="button"
              key={account.id}
              className="account-row"
              aria-label={`Open account ${account.name}`}
              onClick={() => setSelectedId(account.id)}
            >
              <span className={`status-dot ${dot(account.status)}`} />
              <span>
                <strong>{account.name}</strong>
                <small>
                  {account.username} · {levelName(account.level_id)} ·{" "}
                  {plural(account.key_count, "key")} ·{" "}
                  {plural(account.device_count, "device")}
                </small>
              </span>
              <span className="user-security">
                {account.status === "active" &&
                  (account.authenticator_enabled
                    ? "Two-step on"
                    : "Password only")}
                {account.status === "pending" &&
                  !account.activation_pending &&
                  "Needs invitation"}
              </span>
              {account.activation_pending && (
                <span className="badge badge-pending">Invited</span>
              )}
              {account.status === "suspended" && (
                <span className="badge">Suspended</span>
              )}
              <UsageMeter usage={account.usage} />
            </button>
          ))}
        </div>
      ) : (
        <p className="hint">
          {config.account_levels.length
            ? "No accounts yet."
            : "Add a level before creating accounts."}
        </p>
      )}
      {creating && (
        <CreateAccountDialog
          automatic={automatic}
          config={config}
          onCreated={reload}
          onClose={() => setCreating(false)}
        />
      )}
      {selected && (
        <AccountDetail
          automatic={automatic}
          key={selected.id}
          account={selected}
          config={config}
          onChanged={reload}
          onClose={() => setSelectedId(null)}
        />
      )}
    </section>
  );
}
