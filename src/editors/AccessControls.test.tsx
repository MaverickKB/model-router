import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { fixtureConfig, mockJsonFetch } from "../test-fixtures";
import type { Config } from "../types";
import { newClient, newEngine, newLevel, newRoute } from "./defaults";
import { RouteEditor } from "./RouteEditor";
import { LevelEditor } from "./LevelEditor";
import { EngineEditor } from "./EngineEditor";
import { ClientEditor } from "./ClientEditor";
import { BillingSettings } from "../settings/BillingSettings";

function setup() {
  const config = fixtureConfig();
  const save = vi.fn(async (value: Config) => value);
  const common = { config, save, onClose: vi.fn() };
  const user = userEvent.setup();
  async function saved(button: string) {
    await user.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    return save.mock.calls[0][0];
  }
  return { user, common, saved };
}

it("keeps existing routes unchanged unless the operator chooses internal sharing and task matching", async () => {
  const { user, common, saved } = setup();
  const route = { ...newRoute(), name: "auto" };
  common.config.routes = [route];
  render(
    <RouteEditor initial={route} {...common} engines={[]} onDelete={vi.fn()} />,
  );
  const keyless = screen.getByRole("switch", { name: /LAN and Tailscale/ });
  expect(keyless).not.toBeChecked();
  await user.click(keyless);
  await user.selectOptions(
    screen.getByLabelText("When several models qualify"),
    "task_load",
  );
  const result = await saved("Save route");
  expect(result.routes).toEqual([
    { ...route, internal_free_only: true, strategy: "task_load" },
  ]);
});

it("converts a network policy to key-only service access", async () => {
  const { user, common, saved } = setup();
  const policy = {
    ...newClient(),
    name: "Service A",
    allow_network_auth: true,
    source_networks: ["192.0.2.14"],
  };
  common.config.clients = [policy];
  render(
    <ClientEditor
      initial={policy}
      {...common}
      engines={[]}
      onDelete={vi.fn()}
    />,
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: /Kind/ }),
    "service",
  );
  expect(screen.queryByLabelText("Allow shared network access")).toBeNull();
  expect((await saved("Save permissions")).clients[0]).toEqual({
    ...policy,
    kind: "service",
    allow_network_auth: false,
  });
});

it("clears limits on VIP and keeps route grants", async () => {
  const { user, common, saved } = setup();
  const level = {
    ...newLevel(),
    name: "Staff",
    route_names: ["support"],
    token_budget: { max_tokens: 400, window_seconds: 3600 },
    max_concurrency: 1,
  };
  render(<LevelEditor initial={level} {...common} inUse={0} />);
  await user.selectOptions(screen.getByLabelText("Access type"), "vip");
  expect(screen.queryByLabelText("Tokens per window")).toBeNull();
  expect((await saved("Save level")).account_levels[0]).toMatchObject({
    access_type: "vip",
    route_names: ["support"],
    token_budget: null,
    max_concurrency: null,
  });
});

it("sets monetary pricing independently of the token budget", async () => {
  const { user, common, saved } = setup();
  const level = {
    ...newLevel(),
    name: "Pro",
    token_budget: { max_tokens: 400, window_seconds: 3600 },
  };
  render(<LevelEditor initial={level} {...common} inUse={0} />);
  await user.selectOptions(screen.getByLabelText("Access type"), "paid");
  fireEvent.change(screen.getByLabelText("Share of base prices (%)"), {
    target: { value: "80" },
  });
  expect((await saved("Save level")).account_levels[0]).toMatchObject({
    access_type: "paid",
    price_percent: 80,
    token_budget: level.token_budget,
  });
});

it("drops resale approval when the endpoint or credentials change", async () => {
  const { common, user, saved } = setup();
  const engine = {
    ...newEngine(),
    name: "Provider",
    kind: "cloud" as const,
    base_url: "https://api.example/v1",
    resale_agreement: "https://api.example/terms",
    resale_models: ["model-1"],
  };
  common.config.engines = [engine];
  mockJsonFetch(() => ({ engines: [{ ...engine, status: "available" }] }));
  render(<EngineEditor initial={engine} {...common} models={[]} />);
  const models = screen.getByLabelText("Approved model IDs");
  expect(models).toHaveValue("model-1");
  fireEvent.change(screen.getByLabelText(/^Preferred URL/), {
    target: { value: "https://new.example/v1" },
  });
  expect(screen.queryByLabelText("Approved model IDs")).toBeNull();
  expect(
    screen.getByText(/Provider changes clear resale approval/),
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText(/^Preferred URL/), {
    target: { value: engine.base_url },
  });
  expect(screen.getByLabelText("Approved model IDs")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Approved model IDs"), {
    target: { value: "model-2" },
  });
  fireEvent.change(screen.getByLabelText("Resale agreement URL"), {
    target: { value: "https://new.example/terms" },
  });
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Credential type" }),
    "codex_oauth",
  );
  expect(screen.queryByLabelText("Approved model IDs")).toBeNull();
  expect((await saved("Save changes")).engines[0]).toMatchObject({
    credential_type: "codex_oauth",
    resale_models: [],
    resale_agreement: "",
  });
});

it("lists a local transcription model without turning on unrelated operations", async () => {
  const { user, common, saved } = setup();
  const engine = {
    ...newEngine(),
    name: "Recorder",
    base_url: "http://server.example/v1",
  };
  common.config.engines = [engine];
  mockJsonFetch(() => ({ engines: [{ ...engine, status: "available" }] }));
  render(<EngineEditor initial={engine} {...common} models={[]} />);
  await user.click(screen.getByLabelText("List local media models manually"));
  fireEvent.change(screen.getByLabelText("Media model ID"), {
    target: { value: "speech-reader" },
  });
  await user.click(screen.getByRole("button", { name: /Transcription ·/ }));
  await user.click(screen.getByRole("button", { name: "Add media model" }));
  expect((await saved("Save changes")).engines[0]).toMatchObject({
    fixed_catalog: true,
    model_settings: { "speech-reader": { capabilities: ["transcription"] } },
  });
});

it("limits media prices to the operation and plan unit the operator picked", async () => {
  const { user, common, saved } = setup();
  common.config.pricing = [
    {
      model_pattern: "reader",
      prompt_per_million: 0,
      completion_per_million: 0,
      currency: "USD",
    },
  ];
  render(<BillingSettings {...common} />);
  const section = screen.getByText(/Media prices per request/);
  await user.click(section);
  const fields = within(section.parentElement!);
  fireEvent.change(fields.getByLabelText("Transcription · USD"), {
    target: { value: "0.05" },
  });
  fireEvent.change(fields.getByLabelText("Image generation · tokens"), {
    target: { value: "60" },
  });
  expect((await saved("Save prices")).pricing[0]).toMatchObject({
    media_fees: { transcription: 0.05 },
    media_tokens: { image_generation: 60 },
  });
});
