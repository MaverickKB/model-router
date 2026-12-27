import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, vi, expect } from "vitest";
import { newEngine, newRoute } from "../editors/defaults";
import { fixtureConfig } from "../test-fixtures";
import type { Config, State, Job } from "../types";
import { ConnectionDialog } from "./ConnectionDialog";

function setup(kind: "local" | "cloud" = "local") {
  const config = fixtureConfig();
  const engine = { ...newEngine(), name: "Notebook server", kind };
  const route = { ...newRoute(), name: "writing" };
  config.routes = [route];
  config.engines = [engine];
  const state = {
    config,
    engines: [{ ...engine, status: "available" }],
    base_url: "http://router.test/v1",
    events: [],
    route_map: {
      caller_routes: [],
      route_engines: [
        {
          route_id: route.id,
          engine_id: engine.id,
          tier: "primary",
          ready: true,
          dynamic: true,
          models: ["chat"],
        },
      ],
    },
  } as unknown as State;
  const save = vi.fn(async (next: Config) => next);
  const props = {
    state,
    save,
    onClose: vi.fn(),
    onManage: vi.fn(),
    onFix: vi.fn(),
    onTraffic: vi.fn(),
  };
  const view = render(<ConnectionDialog {...props} />);
  return {
    user: userEvent.setup(),
    save,
    state,
    refresh: () => view.rerender(<ConnectionDialog {...props} />),
  };
}

it("withholds offline and paused destinations even when a catalog is listed", () => {
  const { state, refresh } = setup();
  state.engines[0].draining = true;
  refresh();
  expect(screen.getByText("No text route is ready")).toBeVisible();
  expect(screen.queryByText("Create policy and key")).toBeNull();
});

it("requires a separate choice before granting cloud access", async () => {
  const { user } = setup("cloud");
  await user.type(screen.getByPlaceholderText("Office app"), "Notebook");
  expect(screen.getByText("Create policy and key")).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  expect(screen.getByText("Create policy and key")).toBeEnabled();
});

it("verifies only the keyed application and route, without granting shared access", async () => {
  const { user, save, state, refresh } = setup();
  const fetch = vi.fn(
    async () => new Response(JSON.stringify({ key: "example-value" })),
  );
  vi.stubGlobal("fetch", fetch);
  await user.type(screen.getByPlaceholderText("Office app"), "Notebook");
  await user.click(screen.getByText("Create policy and key"));
  await screen.findByText("example-value");
  const saved = save.mock.calls[0][0];
  const policy = saved.clients[0];
  expect(policy).toMatchObject({
    route_names: ["writing"],
    allow_network_auth: false,
    allow_cloud: false,
    allow_direct_models: false,
  });
  expect(saved.security).toEqual(state.config.security);
  expect(fetch).toHaveBeenCalledWith(
    "/api/v1/clients/" + policy.id + "/key?replace=false",
    expect.anything(),
  );
  const event = {
    client_id: policy.id,
    requested: "writing",
    status: "completed",
    http_status: 200,
    caller: { identity_basis: "api_key" },
  } as Job;
  for (const mismatch of [
    { client_id: "other" },
    { requested: "other" },
    { status: "failed" },
    { http_status: 403 },
    { caller: { identity_basis: "operator_test" } },
  ]) {
    state.events = [{ ...event, ...mismatch } as Job];
    refresh();
    expect(screen.queryByText(/App request verified/)).toBeNull();
  }
  state.events = [event];
  refresh();
  expect(screen.getByText(/App request verified/)).toBeVisible();
});
