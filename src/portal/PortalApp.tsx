import { HelpLink } from "../HelpLink";
import { Network, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "../styles.css";
import { PortalAccount } from "./PortalAccount";
import { PortalChat } from "./PortalChat";
import { PortalDownloads } from "./PortalDownloads";
import { PortalDevices } from "./PortalDevices";
import { PortalDisabled } from "./PortalDisabled";
import { PortalKeys } from "./PortalKeys";
import { PortalOverview } from "./PortalOverview";
import { PortalUsage } from "./PortalUsage";
import { hashToken, PortalSignIn } from "./PortalSignIn";
import "./portal.css";
import { usePortalState } from "./usePortalState";

const TABS = [
  "Overview",
  "Chat",
  "Usage",
  "API keys",
  "Downloads",
  "Devices",
  "Account",
] as const;
type Tab = (typeof TABS)[number];

export function PortalApp() {
  const { status, me, signedOut, error, reload, signOut, setError } =
    usePortalState();
  const [tab, setTab] = useState<Tab>("Overview");
  const [keyOpen, setKeyOpen] = useState(false);
  // An activation link is honoured even while another session is signed in:
  // the form stays until the token is consumed, and /activate issues the new session.
  const [token, setToken] = useState(hashToken);
  // A browser shares one portal cookie across tabs. Discard old chat and key
  // views immediately on a session change, without broadcasting account data.
  const sessions = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const channel = new BroadcastChannel("router-portal-session");
    sessions.current = channel;
    channel.onmessage = () => {
      signOut();
      setTab("Overview");
      setError(
        "Your session changed in another tab. Refresh to check your account.",
      );
    };
    return () => channel.close();
  }, [signOut, setError]);
  const connecting = (
    <div className="unlock">
      <Network size={32} />
      <h1>Model Router · Portal</h1>
      <HelpLink guide="portal" />
      <p>{error || "Connecting to your router…"}</p>
    </div>
  );
  if (!status) return connecting;
  if (!status.enabled) return <PortalDisabled />;
  if (signedOut || token)
    return (
      <PortalSignIn
        key={error}
        token={token}
        error={error}
        onSignedIn={async (recovered) => {
          sessions.current?.postMessage("changed");
          setError("");
          setTab(recovered ? "Account" : "Overview");
          await reload();
          setToken("");
          if (recovered)
            setError(
              "Account recovered. Set up a new authenticator to turn two-step verification back on.",
            );
        }}
      />
    );
  // Signed in per /status but /me has not answered yet (or failed transiently):
  // the hook keeps polling, so this is never the sign-in form.
  if (!me) return connecting;
  return (
    <div className="application portal">
      <header className="titlebar">
        <div className="brand">
          <Network size={25} strokeWidth={1.7} />
          <span>Model Router · Portal</span>
        </div>
        <span className="connection">
          <span className="status-dot available" />
          {me.account.name || me.account.username}
        </span>
        <HelpLink guide="portal" />
      </header>
      <nav className="topbar paper" aria-label="Portal navigation">
        <div className="tabs">
          {TABS.map((t) => (
            <button
              key={t}
              aria-current={tab === t ? "page" : undefined}
              className={tab === t ? "active" : ""}
              onClick={() => {
                if (tab === t) return;
                if (
                  keyOpen &&
                  !window.confirm(
                    "Leave API keys? You will lose the only copy of your new key shown here.",
                  )
                )
                  return;
                if (t === "Overview" || t === "API keys") void reload();
                setTab(t);
                setError("");
              }}
            >
              {t}
            </button>
          ))}
        </div>
      </nav>
      {error && (
        <div className="global-error" role="alert">
          {error}
          <button
            className="icon-button"
            aria-label="Dismiss error"
            onClick={() => setError("")}
          >
            <X size={16} />
          </button>
        </div>
      )}
      <div className="workspace">
        <main key={me.account.id + tab}>
          {tab === "Chat" && <PortalChat me={me} reload={reload} />}
          {tab === "Downloads" && (
            <PortalDownloads me={me} onKeys={() => setTab("API keys")} />
          )}
          {tab === "Overview" && (
            <PortalOverview
              me={me}
              onUsage={() => setTab("Usage")}
              onKeys={() => setTab("API keys")}
            />
          )}
          {tab === "Usage" && <PortalUsage />}
          {tab === "API keys" && (
            <PortalKeys
              onKeyOpen={setKeyOpen}
              me={me}
              onChange={reload}
              onError={setError}
            />
          )}
          {tab === "Devices" && (
            <PortalDevices me={me} onChange={reload} onError={setError} />
          )}
          {tab === "Account" && (
            <PortalAccount
              me={me}
              onChange={reload}
              onError={setError}
              onSignedOut={() => {
                sessions.current?.postMessage("changed");
                signOut();
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}
