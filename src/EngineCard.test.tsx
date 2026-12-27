import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { EngineCard } from "./EngineCard";
import { newClient, newEngine, newRoute } from "./editors/defaults";
import { fixtureConfig } from "./test-fixtures";
import type { EngineView } from "./types";

function card(changes: Partial<EngineView> = {}) {
  const engine: EngineView = {
    ...newEngine(),
    name: "Desk",
    base_url: "http://model.test/v1",
    models: [{ id: "writer", capabilities: ["text"], context_length: null }],
    has_credential: false,
    status: "available",
    checked_at: 1800000000,
    observed_at: 1800000000,
    latency_ms: 4,
    error: "",
    inflight: 0,
    last_success: null,
    ...changes,
  };
  const config = fixtureConfig();
  const route = newRoute();
  route.name = "writing";
  route.primary.engine_ids = [engine.id];
  config.routes = [route];
  config.clients = [
    { ...newClient(), name: "Office app", engine_ids: [engine.id] },
  ];
  const props = {
    engine,
    config,
    performance: { rows: [], hours: 24, error: "", onHours: vi.fn() },
    onEdit: vi.fn(),
    onRemove: vi.fn(),
    onChange: vi.fn(),
    onRefresh: vi.fn(),
    onMerge: vi.fn(),
  };
  render(<EngineCard {...props} />);
  return { user: userEvent.setup(), ...props };
}

it("keeps paused models visible without offering them for new requests", async () => {
  const { user, onChange } = card({
    draining: true,
    status: "draining",
    inflight: 1,
  });
  expect(
    screen.getByText(/Paused for new requests.*1 active request/),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Expand Desk" }));
  expect(screen.getByText("Paused for new requests")).toBeVisible();
  expect(screen.getByText(/Only requests that reached/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove engine" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Resume new requests" }));
  expect(onChange).toHaveBeenCalledWith({ enabled: true, draining: false });
});

it("pauses admissions without disabling the engine", async () => {
  const { user, onChange } = card();
  await user.click(screen.getByRole("button", { name: "Expand Desk" }));
  await user.click(screen.getByRole("button", { name: "Pause new requests" }));
  expect(onChange).toHaveBeenCalledWith({ draining: true });
});

it("requires explicit removal with affected policies and routes named", async () => {
  const { user, onRemove } = card();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.click(screen.getByRole("button", { name: "Expand Desk" }));
  const remove = screen.getByRole("button", { name: "Remove engine" });
  await user.click(remove);
  expect(confirm.mock.calls[0][0]).toMatch(/writing[\s\S]*Office app/);
  expect(onRemove).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await user.click(remove);
  expect(onRemove).toHaveBeenCalledOnce();
});

it("lets the operator repair even an old unparseable server port", async () => {
  const { user, onEdit } = card({
    status: "offline",
    base_url: "http://example.test:99999/v1",
    error: "Endpoint URL is invalid",
  });
  expect(screen.getByText(/Endpoint URL is invalid/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Edit connection" }));
  expect(onEdit).toHaveBeenCalledOnce();
});
