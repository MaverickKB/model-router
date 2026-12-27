import { MessageSquareText, RotateCcw, Send, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import type { PortalMe } from "./types";
import { PortalMedia, mediaTasks } from "./PortalMedia";

interface Message {
  role: "user" | "assistant";
  content: string;
}

export function chatRoutes(me: PortalMe) {
  return (
    me.level?.routes.filter(
      (route) =>
        route.ready && (!route.operations || route.operations.includes("text")),
    ) ?? []
  );
}

interface ChatProps {
  me: PortalMe;
  reload: () => Promise<void>;
}

export function PortalChat({ me, reload }: ChatProps) {
  const available = mediaTasks.filter((task) =>
    me.level?.routes.some(
      (route) => route.ready && route.operations?.includes(task.id),
    ),
  );
  const text = chatRoutes(me).length > 0;
  const [selected, setSelected] = useState("");
  const chosen = available.find((task) => task.id === selected);
  const task = chosen ?? (text ? undefined : available[0]);
  return (
    <>
      {available.length > 0 && (
        <section className="portal-page portal-task">
          <label className="field">
            <span>Task</span>
            <select
              aria-label="Task"
              value={task?.id ?? "text"}
              onChange={(e) => setSelected(e.target.value)}
            >
              {text && <option value="text">Chat</option>}
              {available.map((entry) => (
                <option value={entry.id} key={entry.id}>
                  {entry.title}
                </option>
              ))}
            </select>
          </label>
          <small className="hint">
            Changing tasks clears this conversation or result.
          </small>
        </section>
      )}
      {task ? (
        <PortalMedia key={task.id} task={task} me={me} reload={reload} />
      ) : (
        <TextChat me={me} reload={reload} />
      )}
    </>
  );
}

function TextChat({ me, reload }: ChatProps) {
  const routes = chatRoutes(me);
  const [route, setRoute] = useState(routes[0]?.name ?? "");
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const ready = routes.some((entry) => entry.name === route);
  const full = messages.length > 100;

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
    if (!busy) input.current?.focus({ preventScroll: true });
  }, [messages, busy]);

  function clear() {
    setMessages([]);
    setDraft("");
    setError("");
    setRoute(ready ? route : (routes[0]?.name ?? ""));
  }

  async function send() {
    if (!ready || request.current || !draft.trim() || full) return;
    const outgoing: Message[] = [
      ...messages,
      { role: "user", content: draft.trim() },
    ];
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessages(outgoing);
    setDraft("");
    setError("");
    try {
      const result = await api<{ reply: string }>("/api/v1/portal/chat", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({
          account_id: me.account.id,
          route,
          messages: outgoing,
        }),
      });
      if (!controller.signal.aborted)
        setMessages([
          ...outgoing,
          { role: "assistant", content: result.reply },
        ]);
    } catch (err) {
      setMessages(messages);
      setDraft(draft);
      if (err instanceof ApiError && [401, 403, 409].includes(err.status)) {
        await reload();
      }
      if (!controller.signal.aborted)
        setError(
          err instanceof Error ? err.message : "Unable to reach the router.",
        );
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return (
    <section className="portal-page portal-chat">
      <div className="section-heading">
        <div>
          <h1>Chat</h1>
          <p>
            Usage counts toward {me.account.name || me.account.username}’s
            account. Leaving Chat clears this conversation.
          </p>
        </div>
        <button
          type="button"
          onClick={clear}
          disabled={busy || (!messages.length && !draft && !error)}
        >
          <RotateCcw size={15} />
          New chat
        </button>
      </div>
      <label className="field">
        <span>Chat route</span>
        <select
          value={route}
          disabled={busy || messages.length > 0 || !routes.length}
          onChange={(e) => setRoute(e.target.value)}
        >
          {!ready && (
            <option value={route}>
              {route || "No chat routes"} · Unavailable
            </option>
          )}
          {routes.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
              {item.purpose ? " · " + item.purpose : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="chat-log" ref={log} role="log" aria-label="Conversation">
        {!messages.length && (
          <div className="chat-welcome">
            <MessageSquareText size={32} strokeWidth={1.5} />
            <h2>
              {ready
                ? "What would you like to work on?"
                : "No chat route selected"}
            </h2>
            <p>
              {ready
                ? "Start with a question. No API key is needed here."
                : "Select an available chat route or ask your administrator about access."}
            </p>
          </div>
        )}
        {messages.map((message, i) => (
          <div className={"chat-message " + message.role} key={i}>
            <strong>{message.role === "user" ? "You" : route}</strong>
            <p>{message.content}</p>
          </div>
        ))}
        {busy && <p className="hint">Waiting for {route}…</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      {(full || (!ready && !!messages.length)) && (
        <p role="alert">Start a new chat to continue.</p>
      )}
      <form
        className="chat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={input}
          aria-label="Message"
          maxLength={65536}
          rows={2}
          placeholder="Write a message…"
          value={draft}
          disabled={!ready || busy || full}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {busy ? (
          <button type="button" onClick={() => request.current?.abort()}>
            <Square size={14} />
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="primary"
            disabled={!draft.trim() || full || !ready}
          >
            <Send size={15} />
            Send
          </button>
        )}
      </form>
      <small className="hint">
        Enter sends. Shift + Enter adds a line. Start a new chat to change
        routes.
      </small>
    </section>
  );
}
