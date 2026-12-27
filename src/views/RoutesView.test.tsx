import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { newClient, newEngine, newLevel, newRoute } from "../editors/defaults";
import { fixtureConfig, mockJsonFetch } from "../test-fixtures";
import type {
  Config,
  EngineView,
  ObservedCaller,
  Route,
  RouteMap,
} from "../types";
import { RoutesView } from "./RoutesView";

function example() {
  const config = fixtureConfig();
  const route = { ...newRoute(), name: "writing" };
  const policy = {
    ...newClient(),
    name: "Writing app",
    route_names: ["writing"],
  };
  config.clients = [policy];
  config.routes = [route, { ...newRoute(), name: "other" }];
  config.account_levels = [
    { ...newLevel(), name: "Staff", route_names: ["*"] },
  ];
  const app: ObservedCaller = {
    id: "external",
    policy_id: null,
    name: "Unknown caller",
    source_address: "192.0.2.8",
    software: "example",
    reported_name: "Notes app",
    identity_basis: "shared_access",
    last_seen: 1800000000,
    last_path: "/v1/chat/completions",
  };
  const operator: ObservedCaller = {
    ...app,
    id: "operator",
    identity_basis: "operator_test",
    policy_id: policy.id,
  };
  const engine: EngineView = {
    ...newEngine(),
    name: "Local model",
    base_url: "http://model.test/v1",
    models: [],
    has_credential: false,
    status: "available",
    checked_at: 0,
    observed_at: 0,
    latency_ms: null,
    error: "",
    inflight: 0,
    last_success: null,
  };
  const topology: RouteMap = {
    route_engines: [],
    caller_routes: [
      {
        caller_id: app.id,
        route_id: route.id,
        ready_engines: [],
        reason: "Route is outside the client's allowlist",
      },
      {
        caller_id: operator.id,
        route_id: route.id,
        ready_engines: [engine.id],
        reason: "Eligible text path",
      },
    ],
    policy_routes: [
      {
        policy_id: policy.id,
        route_id: route.id,
        ready_engines: [engine.id],
        reason: "Eligible text path",
      },
    ],
  };
  return {
    config,
    topology,
    callers: [operator, app],
    engines: [engine],
    activeRoute: null as Route | null,
    onSelect: vi.fn(),
    save: vi.fn(async (config: Config) => config),
    onDelete: vi.fn(),
    jobs: [],
    onCaller: vi.fn(),
    onEngine: vi.fn(),
    onJob: vi.fn(),
  };
}

it("keeps a denied app separate from a passing operator test and clears stale replies", async () => {
  const props = example();
  const user = userEvent.setup();
  const calls = mockJsonFetch(() => ({
    choices: [{ message: { content: "Hello!" } }],
  }));
  render(<RoutesView {...props} />);
  const app = screen.getByLabelText("Observed app");
  expect(within(app).getAllByRole("option")).toHaveLength(2);
  await user.selectOptions(app, "external");
  expect(screen.getByRole("status")).toHaveTextContent("lacks permission");
  expect(screen.getByRole("status")).toHaveTextContent("Connect a caller");
  await user.click(screen.getByRole("button", { name: "Test a policy" }));
  await user.selectOptions(
    screen.getByLabelText("Permission policy"),
    props.config.clients[0].id,
  );
  await user.click(screen.getByRole("button", { name: "Test this policy" }));
  expect(calls[0].body).toEqual({
    client_id: props.config.clients[0].id,
    route: "writing",
  });
  expect(await screen.findByText("Hello!")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    "App access remains unverified",
  );
  await user.selectOptions(
    screen.getByLabelText("Route"),
    props.config.routes[1].id,
  );
  expect(screen.queryByText("Hello!")).toBeNull();
});

it("refreshes app-specific destination and shows paused state while the engine drains", async () => {
  const props = example();
  const app = props.callers[1];
  app.identity_basis = "api_key";
  const edge = props.topology.caller_routes[0];
  edge.policy_id = props.config.clients[0].id;
  edge.ready_engines = [props.engines[0].id];
  const user = userEvent.setup();
  const view = render(<RoutesView {...props} />);
  await user.selectOptions(screen.getByLabelText("Observed app"), app.id);
  expect(screen.getByRole("status")).toHaveTextContent("Local model");
  await user.click(screen.getByRole("button", { name: /Review policy/ }));
  expect(props.onCaller).toHaveBeenCalledWith(props.config.clients[0]);
  edge.ready_engines = [];
  edge.reason = "No eligible text destination";
  props.engines[0].draining = true;
  props.engines[0].status = "draining";
  view.rerender(<RoutesView {...props} />);
  expect(screen.getByRole("status")).toHaveTextContent(
    "No eligible text destination",
  );
  expect(
    screen.getByRole("button", { name: "Select engine Local model" }),
  ).toHaveTextContent("Paused for new requests");
});

it("asks before abandoning route changes and omits deletion for an unsaved route", async () => {
  const props = example();
  const user = userEvent.setup();
  props.activeRoute = newRoute();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<RoutesView {...props} />);
  expect(screen.queryByRole("button", { name: "Remove route" })).toBeNull();
  const name = screen.getByPlaceholderText("e.g. research");
  await user.type(name, "new-app");
  for (const action of ["Back to routes", "Map", "Test a policy", /writing/]) {
    await user.click(screen.getByRole("button", { name: action }));
    expect(name).toHaveValue("new-app");
    expect(props.onSelect).not.toHaveBeenCalled();
  }
  expect(confirm).toHaveBeenCalledTimes(4);
});

it("lists affected permissions and offers cancellation before route removal", async () => {
  const props = example();
  const user = userEvent.setup();
  props.activeRoute = props.config.routes[0];
  render(<RoutesView {...props} />);
  const remove = screen.getByRole("button", { name: "Remove route" });
  await user.click(remove);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Writing app");
  expect(dialog).toHaveTextContent("Staff");
  await user.click(screen.getByText("Keep route"));
  expect(props.onDelete).not.toHaveBeenCalled();
  await user.click(remove);
  await user.click(screen.getByText("Confirm removal"));
  expect(props.onDelete).toHaveBeenCalledOnce();
});
