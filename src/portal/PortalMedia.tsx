import { useEffect, useRef, useState } from "react";
import type { PortalMe } from "./types";

export const mediaTasks = [
  {
    id: "image_generation",
    title: "Generate image",
    path: "images/generations",
  },
  { id: "speech", title: "Text to speech", path: "audio/speech" },
  {
    id: "transcription",
    title: "Transcribe audio",
    path: "audio/transcriptions",
  },
] as const;

type Task = (typeof mediaTasks)[number];
type Result = {
  audio?: string;
  image?: string;
  link?: string;
  transcript?: string;
};

function imageResult(data: { image?: string; url?: string }): Result {
  if (data.image) {
    let mime = "";
    if (data.image.startsWith("iVBORw0KGgo")) mime = "image/png";
    if (data.image.startsWith("/9j/")) mime = "image/jpeg";
    if (/^UklGR.{5}[A-Za-z0-9+/]XRUJQ/.test(data.image)) mime = "image/webp";
    if (mime) return { image: "data:" + mime + ";base64," + data.image };
  }
  if (data.url?.startsWith("https://")) {
    const link = new URL(data.url);
    if (link.protocol === "https:" && !link.username && !link.password)
      return { link: link.href };
  }
  throw new Error("The route returned an unsupported image format.");
}

export function PortalMedia({
  task,
  me,
  reload,
}: {
  task: Task;
  me: PortalMe;
  reload: () => Promise<void>;
}) {
  const routes =
    me.level?.routes.filter(
      (route) => route.ready && route.operations?.includes(task.id),
    ) ?? [];
  const [route, setRoute] = useState(routes[0]?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result>({});
  const request = useRef<AbortController | null>(null);
  const ready = routes.some((entry) => entry.name === route);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(
    () => () => {
      if (result.audio) URL.revokeObjectURL(result.audio);
    },
    [result.audio],
  );

  async function submit(form: HTMLFormElement) {
    if (request.current || !ready) return;
    setError("");
    setResult({});
    const fields = new FormData(form);
    const headers: Record<string, string> = {
      "X-Portal-Account": me.account.id,
      "X-Portal-Route": encodeURIComponent(route),
    };
    let body: FormData | string;
    if (task.id === "transcription") {
      const file = fields.get("file");
      if (!(file instanceof File) || !file.size || file.size > 2000000) {
        setError("Choose a nonempty audio file up to 2 MB.");
        return;
      }
      body = fields;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(Object.fromEntries(fields));
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const response = await fetch("/api/v1/portal/" + task.path, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        if ([401, 403, 409].includes(response.status)) await reload();
        const failure = await response.json();
        throw new Error(
          typeof failure.detail === "string"
            ? failure.detail
            : "Check your inputs and try again.",
        );
      }
      if (task.id === "speech") {
        const audio = await response.blob();
        if (!controller.signal.aborted)
          setResult({ audio: URL.createObjectURL(audio) });
      } else {
        const data = await response.json();
        if (!controller.signal.aborted)
          setResult(
            task.id === "transcription"
              ? { transcript: data.text || "No speech detected." }
              : imageResult(data),
          );
      }
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : "The request failed.");
    } finally {
      setBusy(false);
      request.current = null;
    }
  }

  return (
    <section className="portal-page portal-media">
      <div className="section-heading">
        <div>
          <h1>{task.title}</h1>
          <p>
            Each request counts toward {me.account.name || me.account.username}
            ’s usage. Media charges may apply.
          </p>
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        <label className="field">
          <span>Route</span>
          <select
            value={route}
            disabled={busy}
            onChange={(e) => {
              setRoute(e.target.value);
              setResult({});
            }}
          >
            {!ready && <option value={route}>Select a route</option>}
            {routes.map((item) => (
              <option value={item.name} key={item.name}>
                {item.name}
                {item.purpose ? " · " + item.purpose : ""}
              </option>
            ))}
          </select>
        </label>
        {task.id === "transcription" ? (
          <label className="field">
            <span>Audio file up to 2 MB</span>
            <input
              required
              type="file"
              name="file"
              accept="audio/*"
              disabled={busy}
            />
          </label>
        ) : (
          <label className="field">
            <span>
              {task.id === "speech" ? "Text to read" : "Describe the image"}
            </span>
            <textarea
              required
              rows={4}
              maxLength={65536}
              name={task.id === "speech" ? "input" : "prompt"}
              disabled={busy}
            />
          </label>
        )}
        {task.id === "speech" && (
          <label className="field">
            <span>Voice name</span>
            <input
              name="voice"
              required
              maxLength={100}
              placeholder="Voice supported by this route"
              disabled={busy}
            />
          </label>
        )}
        {busy ? (
          <button type="button" onClick={() => request.current?.abort()}>
            Working… Stop
          </button>
        ) : (
          <button className="primary" disabled={!ready}>
            {task.id === "speech" ? "Generate audio" : task.title}
          </button>
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      <div role="status">
        {result.transcript && (
          <p className="portal-transcript">{result.transcript}</p>
        )}
        {result.audio && <audio controls src={result.audio} />}
        {result.image && (
          <>
            <img src={result.image} alt="Generated image" />
            <a href={result.image} download="image">
              Download image
            </a>
          </>
        )}
        {result.link && (
          <a target="_blank" rel="noreferrer noopener" href={result.link}>
            Open image on {new URL(result.link).hostname}
          </a>
        )}
      </div>
    </section>
  );
}
