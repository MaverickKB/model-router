import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { PortalApp } from "./PortalApp";
import type { PortalKey, PortalMe, PortalStatus } from "./types";

type Reply = { status?: number; body?: unknown };
type Handler = (body: unknown) => Reply;

// Records every request so a test can prove the portal never asks for operator state.
function stubFetch(routes: Record<string, Handler>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const key = `${init?.method || "GET"} ${input}`;
      calls.push(key);
      const handler = routes[key];
      if (!handler) throw new Error(`Unexpected request ${key}`);
      const { status = 200, body = {} } = handler(
        init?.body ? JSON.parse(String(init.body)) : undefined,
      );
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return calls;
}

const enabled: PortalStatus = {
  enabled: true,
  device_registration_enabled: false,
  signed_in: true,
};

function fixtureMe(overrides: Partial<PortalMe> = {}): PortalMe {
  return {
    account: {
      id: "acct1",
      username: "alice",
      name: "Alice",
      status: "active",
      created: 1_700_000_000,
      activated_at: 1_700_000_100,
      last_login: 1_700_000_200,
    },
    level: {
      id: "lvl1",
      name: "Standard",
      description: "Everyday access",
      routes: [
        { name: "chat", purpose: "General chat", ready: true },
        { name: "private", purpose: "Local only", ready: false },
      ],
      model_patterns: [],
      allow_cloud: false,
      allow_direct_models: true,
      token_budget: { max_tokens: 200_000, window_seconds: 3600 },
      max_concurrency: 2,
    },
    usage: {
      window_start: 1_700_000_000,
      window_seconds: 3600,
      max_tokens: 200_000,
      used: 42_100,
      reserved: 0,
      active_requests: 1,
      max_concurrency: 2,
      resets_at: 1_700_003_600,
    },
    keys: [],
    devices: { observed: [], registered: null },
    source_address: "192.0.2.40",
    base_url: "http://router.test/v1",
    ...overrides,
  };
}

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.useRealTimers();
});

it("shows the not-enabled state without a sign-in form and never requests operator state", async () => {
  const calls = stubFetch({
    "GET /api/v1/portal/status": () => ({
      body: {
        enabled: false,
        device_registration_enabled: false,
        signed_in: false,
      },
    }),
  });
  render(<PortalApp />);
  expect(
    await screen.findByText(
      "User accounts are not enabled on this router. Ask the administrator.",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(calls.length).toBeGreaterThan(0);
  expect(
    calls.every((c) => c.split(" ")[1].startsWith("/api/v1/portal/")),
  ).toBe(true);
});

it("offers sign-in only and verifies the second step before opening the account", async () => {
  const user = userEvent.setup();
  let signedIn = false;
  const login = vi.fn((body: unknown) => {
    if (!(body as { code?: string }).code) return { status: 428 };
    signedIn = true;
    return { body: { ok: true } };
  });
  const calls = stubFetch({
    "GET /api/v1/portal/status": () => ({
      body: { ...enabled, signed_in: signedIn },
    }),
    "POST /api/v1/portal/login": login,
    "GET /api/v1/portal/me": () => ({ body: fixtureMe() }),
  });
  render(<PortalApp />);
  expect(await screen.findByText(/Invitation only/)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /register|sign up|create account/i }),
  ).toBeNull();
  await user.type(screen.getByLabelText("Username"), "alice");
  await user.type(screen.getByLabelText("Password"), "sample password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  const code = await screen.findByLabelText("Authenticator code");
  expect(calls).not.toContain("GET /api/v1/portal/me");
  await user.type(code, "029154");
  await user.click(screen.getByRole("button", { name: "Verify code" }));
  expect(
    await screen.findByRole("heading", { name: "Alice" }),
  ).toBeInTheDocument();
  expect(login).toHaveBeenLastCalledWith({
    username: "alice",
    password: "sample password",
    remember: true,
    code: "029154",
  });
  expect(calls.every((call) => call.includes("/api/v1/portal/"))).toBe(true);
});

it("activation form appears from the hash token, submits it and clears the hash", async () => {
  history.replaceState(null, "", "/portal/activate#token=mra_secret");
  let signedIn = false;
  const activate = vi.fn(() => {
    signedIn = true;
    return { body: { ok: true } };
  });
  stubFetch({
    "GET /api/v1/portal/status": () => ({
      body: { ...enabled, signed_in: signedIn },
    }),
    "POST /api/v1/portal/activate": activate,
    "GET /api/v1/portal/me": () => ({ body: fixtureMe() }),
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText(/^New password/),
    "correct horse battery",
  );
  await user.type(
    screen.getByLabelText("Confirm password"),
    "correct horse battery",
  );
  expect(screen.queryByLabelText("Username")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Activate account" }));
  expect(
    await screen.findByRole("heading", { name: "Alice" }),
  ).toBeInTheDocument();
  expect(activate).toHaveBeenCalledWith({
    token: "mra_secret",
    password: "correct horse battery",
  });
  expect(location.hash).toBe("");
  expect(location.pathname).toBe("/portal");
});

it("overview lists allowed routes with ready dots, the usage meter and limits", async () => {
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: fixtureMe() }),
  });
  const { container } = render(<PortalApp />);
  expect(
    await screen.findByRole("heading", { name: "Alice" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Standard · Everyday access")).toBeInTheDocument();
  expect(screen.getByText("chat")).toBeInTheDocument();
  expect(screen.getByText("private")).toBeInTheDocument();
  expect(
    container.querySelectorAll(".portal-routes .status-dot.available"),
  ).toHaveLength(1);
  expect(
    container.querySelectorAll(".portal-routes .status-dot.unavailable"),
  ).toHaveLength(1);
  expect(
    screen.getByText(/42,100 of 200,000 tokens · resets/),
  ).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "42100",
  );
  expect(screen.getByText("1 of 2 slots in use")).toBeInTheDocument();
  expect(screen.getByText("http://router.test/v1")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Create your first API key" }),
  ).toBeInTheDocument();
});

it("create key reveals the secret once with the snippet and revoke removes it", async () => {
  let keys: PortalKey[] = [];
  const created = vi.fn((body: unknown) => {
    const record = {
      id: "k1",
      name: (body as { name: string }).name,
      created: 1,
      last_used: null,
    };
    keys = [record];
    return { status: 201, body: { key: "mru_onlyonce", record } };
  });
  const revoked = vi.fn(() => {
    keys = [];
    return { body: { ok: true } };
  });
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: fixtureMe({ keys }) }),
    "POST /api/v1/portal/keys": created,
    "DELETE /api/v1/portal/keys/k1": revoked,
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "API keys" }));
  await user.type(screen.getByLabelText("Key name"), "laptop");
  await user.click(screen.getByRole("button", { name: "Create key" }));
  expect(await screen.findByText("mru_onlyonce")).toBeInTheDocument();
  expect(created).toHaveBeenCalledWith({ name: "laptop" });
  expect(
    screen.getByText(/OPENAI_BASE_URL=http:\/\/router.test\/v1/),
  ).toHaveTextContent("OPENAI_API_KEY=mru_onlyonce");
  const list = screen.getByRole("list", { name: "Your API keys" });
  expect(within(list).getByText("laptop")).toBeInTheDocument();
  await user.click(within(list).getByRole("button", { name: "Revoke" }));
  expect(within(list).getByText("Revoke laptop?")).toBeInTheDocument();
  await user.click(within(list).getByRole("button", { name: "Revoke" }));
  expect(revoked).toHaveBeenCalled();
  expect(
    await screen.findByText(
      "No keys yet. Create one to start sending requests.",
    ),
  ).toBeInTheDocument();
  expect(within(list).queryByText("laptop")).toBeNull();
  expect(screen.queryByText("mru_onlyonce")).toBeNull();
});

it("devices page hides registration when registered is null and shows dev-mode copy, prefilled address and the precedence badge when enabled", async () => {
  let me = fixtureMe({
    devices: {
      observed: [
        {
          source_address: "192.0.2.41",
          software: "python-requests/2.33.0",
          reported_name: "",
          last_seen: 1_700_000_300,
          last_path: "/v1/chat/completions",
          via: "key",
          credential_name: "laptop",
        },
      ],
      registered: null,
    },
  });
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: me }),
  });
  const user = userEvent.setup();
  const first = render(<PortalApp />);
  await user.click(await screen.findByRole("button", { name: "Devices" }));
  expect(screen.getByText("Seen recently")).toBeInTheDocument();
  expect(screen.getByText(/192\.0\.2\.41 · key laptop/)).toBeInTheDocument();
  expect(screen.queryByText("Registered devices")).toBeNull();
  expect(screen.queryByText(/Dev mode:/)).toBeNull();
  first.unmount();

  me = fixtureMe({
    devices: {
      observed: [],
      registered: [
        {
          id: "d1",
          address: "192.0.2.40",
          name: "workstation",
          enabled: true,
          created: 1,
          last_matched: null,
          shadowed: true,
        },
      ],
    },
  });
  render(<PortalApp />);
  await user.click(await screen.findByRole("button", { name: "Devices" }));
  expect(screen.getByText("Registered devices")).toBeInTheDocument();
  expect(
    screen.getByText(
      "Dev mode: a registered address can use your allowed routes without a key. Anyone at that address gets your access and counts against your limits.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByLabelText(/^Address/)).toHaveValue("192.0.2.40");
  expect(
    screen.getByText("Takes precedence over an administrator network policy"),
  ).toBeInTheDocument();
});

it("a 403 from /me reloads status and shows the disabled state", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let accountsEnabled = true;
  const status = vi.fn(() => ({
    body: {
      enabled: accountsEnabled,
      device_registration_enabled: false,
      signed_in: accountsEnabled,
    },
  }));
  stubFetch({
    "GET /api/v1/portal/status": status,
    "GET /api/v1/portal/me": () =>
      accountsEnabled
        ? { body: fixtureMe() }
        : {
            status: 403,
            body: { detail: "User accounts are not enabled on this router" },
          },
  });
  render(<PortalApp />);
  expect(
    await screen.findByRole("heading", { name: "Alice" }),
  ).toBeInTheDocument();
  expect(status).toHaveBeenCalledTimes(1);
  accountsEnabled = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(
    await screen.findByText(
      "User accounts are not enabled on this router. Ask the administrator.",
    ),
  ).toBeInTheDocument();
  expect(status).toHaveBeenCalledTimes(2);
});

it("shows the connecting state, not the sign-in form, until /me answers and retries a failed first load", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let reachable = false;
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => {
      if (!reachable) throw new TypeError("Failed to fetch");
      return { body: fixtureMe() };
    },
  });
  render(<PortalApp />);
  expect(await screen.findByText("Failed to fetch")).toBeInTheDocument();
  expect(screen.queryByLabelText("Username")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  reachable = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(
    await screen.findByRole("heading", { name: "Alice" }),
  ).toBeInTheDocument();
});

it("activation form appears from the hash token even while another session is signed in", async () => {
  history.replaceState(null, "", "/portal/activate#token=mra_reset");
  let username = "alice";
  const activate = vi.fn(() => {
    username = "bob";
    return { body: { ok: true } };
  });
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "POST /api/v1/portal/activate": activate,
    "GET /api/v1/portal/me": () => ({
      body: fixtureMe({
        account: { ...fixtureMe().account, username, name: "" },
      }),
    }),
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText(/^New password/),
    "correct horse battery",
  );
  expect(screen.queryByRole("heading", { name: "alice" })).toBeNull();
  await user.type(
    screen.getByLabelText("Confirm password"),
    "correct horse battery",
  );
  await user.click(screen.getByRole("button", { name: "Activate account" }));
  expect(
    await screen.findByRole("heading", { name: "bob" }),
  ).toBeInTheDocument();
  expect(activate).toHaveBeenCalledWith({
    token: "mra_reset",
    password: "correct horse battery",
  });
  expect(location.hash).toBe("");
});

it("a failed sign-out is reported and keeps the dashboard; a successful one shows the sign-in form", async () => {
  let reachable = false;
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: fixtureMe() }),
    "POST /api/v1/portal/logout": () => {
      if (!reachable) throw new TypeError("Failed to fetch");
      return { body: { ok: true } };
    },
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Account" }));
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Sign out failed. Failed to fetch",
  );
  expect(screen.getByRole("heading", { name: "Account" })).toBeInTheDocument();
  reachable = true;
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  expect(
    await screen.findByRole("button", { name: "Sign in" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Account" })).toBeNull();
});

it("observed connections from one host on one key render as distinct rows without key collisions", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const observed = {
    source_address: "192.0.2.41",
    reported_name: "",
    last_seen: 1_700_000_300,
    last_path: "/v1/chat/completions",
    via: "key" as const,
    credential_name: "laptop",
  };
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({
      body: fixtureMe({
        devices: {
          observed: [
            { ...observed, software: "curl/8.7.1" },
            { ...observed, software: "python-requests/2.33.0" },
          ],
          registered: null,
        },
      }),
    }),
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Devices" }));
  const list = screen.getByRole("list", { name: "Recently seen devices" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  expect(
    errors.mock.calls.some((call) => String(call[0]).includes("same key")),
  ).toBe(false);
  errors.mockRestore();
});

it("distinguishes reserved tokens, exhausted budgets and busy request slots", async () => {
  const me = fixtureMe();
  const usage = me.usage!;
  usage.reserved = 10_000;
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: me }),
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  expect(await screen.findByText("147,900 tokens available")).toBeVisible();
  expect(screen.getByText(/10,000 tokens reserved/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "API keys" }));
  usage.reserved = 160_000;
  usage.active_requests = 2;
  await user.click(screen.getByRole("button", { name: "Overview" }));
  expect(
    await screen.findByText(/remaining tokens are reserved/),
  ).toBeVisible();
  expect(screen.getByText("0 tokens available")).toBeVisible();
  expect(screen.getByText(/All request slots are busy/)).toBeVisible();
  expect(screen.queryByText(/Budget reached/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "API keys" }));
  usage.reserved = 0;
  usage.active_requests = 0;
  usage.used = 200_100;
  await user.click(screen.getByRole("button", { name: "Overview" }));
  expect(await screen.findByText(/Budget reached/)).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "200000",
  );
  expect(screen.getByText(/200,100 of 200,000/)).toBeVisible();
});

it("does not invent a cap or reset for an unlimited account", async () => {
  const me = fixtureMe();
  me.usage!.max_tokens = null;
  me.usage!.max_concurrency = null;
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: me }),
  });
  render(<PortalApp />);
  expect(await screen.findByText("No token limit")).toBeVisible();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.queryByText(/resets/)).toBeNull();
  expect(screen.getByText(/No concurrency limit/)).toBeVisible();
});

it("refreshes usage and switches history periods independently of the budget", async () => {
  const me = fixtureMe();
  const today = {
    requests: 1,
    prompt_tokens: 8,
    completion_tokens: 3,
    estimated_tokens: 0,
    total_tokens: 11,
  };
  const all = {
    ...today,
    requests: 2,
    total_tokens: 22,
    prompt_tokens: 16,
    completion_tokens: 6,
  };
  const ranges = { day: today, week: today, month: all, all_time: all };
  const report = {
    generated_at: 1700000000,
    live: me.usage,
    currency: "",
    ranges,
    keys: [{ key_id: "key1", name: "Notebook", ranges }],
    models: [{ model: "demo", ...ranges }],
  };
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: me }),
    "GET /api/v1/portal/usage": () => ({ body: report }),
  });
  render(<PortalApp />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "View usage by key and model" }),
  );
  const tables = await screen.findAllByRole("table");
  expect(within(tables[0]).getByText("11")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "30 days" }));
  for (const table of tables)
    expect(within(table).getByText("22")).toBeVisible();
  expect(screen.getByText("157,900 tokens available")).toBeVisible();
  report.live!.used = 200_000;
  await user.click(screen.getByRole("button", { name: "Refresh usage" }));
  expect(await screen.findByText(/Budget reached/)).toBeVisible();
});

it("sends only this account's chat route and clears conversation on leaving", async () => {
  const user = userEvent.setup();
  const me = fixtureMe();
  me.level!.routes.push({
    name: "images",
    purpose: "Image generation",
    ready: true,
    operations: ["image_generation"],
  });
  const submit = vi.fn(() => ({ body: { reply: "A private answer" } }));
  const calls = stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: me }),
    "POST /api/v1/portal/chat": submit,
  });
  render(<PortalApp />);
  await user.click(await screen.findByRole("button", { name: "Chat" }));
  expect(screen.getByLabelText("Chat route")).toHaveValue("chat");
  expect(screen.queryByRole("option", { name: /images/ })).toBeNull();
  await user.type(screen.getByLabelText("Message"), "Hi{Enter}");
  expect(await screen.findByText("A private answer")).toBeVisible();
  expect(submit).toHaveBeenCalledWith({
    account_id: "acct1",
    route: "chat",
    messages: [{ role: "user", content: "Hi" }],
  });
  await user.click(screen.getByRole("button", { name: "Devices" }));
  await user.click(screen.getByRole("button", { name: "Chat" }));
  expect(screen.queryByText("A private answer")).toBeNull();
  expect(calls.every((call) => call.includes("/api/v1/portal/"))).toBe(true);
});

it("discards stale chat on an account change and offers only available packages", async () => {
  const user = userEvent.setup();
  let current = fixtureMe();
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: current }),
    "POST /api/v1/portal/chat": () => {
      current = fixtureMe({
        account: {
          ...current.account,
          id: "acct2",
          name: "Bob",
          username: "bob",
        },
      });
      return { status: 409, body: { detail: "Account changed" } };
    },
    "GET /api/v1/portal/downloads": () => ({
      body: {
        desktop_base_url: "http://192.168.1.10:8080/v1",
        files: [
          {
            url: "/api/v1/portal/downloads/desktop.zip",
            label: "Windows",
            size: 1048576,
          },
          {
            url: "/api/v1/portal/downloads/desktop-mac-arm64.zip",
            label: "macOS · Apple silicon",
            size: 2097152,
          },
        ],
      },
    }),
  });
  render(<PortalApp />);
  await user.click(await screen.findByRole("button", { name: "Chat" }));
  await user.type(screen.getByLabelText("Message"), "private draft{Enter}");
  expect(await screen.findByText("Bob")).toBeVisible();
  expect(screen.getByLabelText("Message")).toHaveValue("");
  expect(screen.queryByText("private draft")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Downloads" }));
  expect(await screen.findByRole("button", { name: /Windows/ })).toBeEnabled();
  expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute(
    "href",
    "/assets/help/portal.html",
  );
  expect(
    screen.getByRole("link", { name: "Windows installation guide" }),
  ).toHaveAttribute("href", "/assets/help/windows.html");
  expect(screen.getByText(/one-time setup code/)).toBeVisible();
  expect(screen.getByText("http://192.168.1.10:8080/v1")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Copy desktop address" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Download config.yaml" }),
  ).toBeEnabled();
  expect(screen.getByRole("button", { name: /macOS/ })).toBeEnabled();
  expect(
    screen.getByRole("link", { name: "Mac installation guide" }),
  ).toHaveAttribute("href", "/assets/help/mac.html");
});

it("offers only assigned tasks and keeps remote image links opt-in", async () => {
  const user = userEvent.setup();
  const me = fixtureMe();
  me.level!.routes[0].operations = ["text", "vision"];
  me.level!.routes.push({
    name: "image-route",
    purpose: "Art",
    ready: true,
    operations: ["image_generation"],
  });
  const renderImage = vi.fn(() => ({
    body: { url: "https://cdn.example.org/picture.png" },
  }));
  stubFetch({
    "GET /api/v1/portal/status": () => ({ body: enabled }),
    "GET /api/v1/portal/me": () => ({ body: me }),
    "POST /api/v1/portal/images/generations": renderImage,
  });
  render(<PortalApp />);
  await user.click(await screen.findByRole("button", { name: "Chat" }));
  expect(screen.queryByRole("option", { name: "Text to speech" })).toBeNull();
  await user.selectOptions(screen.getByLabelText("Task"), "image_generation");
  expect(screen.getByLabelText("Route")).toHaveValue("image-route");
  await user.type(screen.getByLabelText("Describe the image"), "garden");
  await user.click(screen.getByRole("button", { name: "Generate image" }));
  expect(
    await screen.findByRole("link", { name: "Open image on cdn.example.org" }),
  ).toHaveAttribute("rel", "noreferrer noopener");
  expect(screen.queryByRole("img")).toBeNull();
  expect(renderImage).toHaveBeenCalledWith({ prompt: "garden" });
});

it("keeps an invitation private and open when following help", async () => {
  history.replaceState(null, "", "/portal#token=sample");
  const calls = stubFetch({
    "GET /api/v1/portal/status": () => ({
      body: { ...enabled, signed_in: false },
    }),
  });
  render(<PortalApp />);
  await screen.findByRole("button", { name: "Activate account" });
  const link = screen.getByRole("link", { name: "Help" });
  expect(link).toHaveAttribute("href", "/assets/help/portal.html");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(calls).toEqual(["GET /api/v1/portal/status"]);
});
