import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureConfig, mockJsonFetch } from "../test-fixtures";
import type { Config } from "../types";
import { SettingsPage } from "./SettingsPage";

describe("Saved settings and inherited choices", () => {
  beforeEach(() => {
    mockJsonFetch(() => ({ accounts: [], devices: [] }));
  });
  it("makes an inherited open scope visible without changing it on visit", async () => {
    const config = fixtureConfig();
    config.upgraded_from_schema = 0;
    config.security.operator_auth_enabled = false;
    config.security.client_auth_enabled = false;
    config.security.operator_networks = ["192.0.2.0/24"];
    Object.assign(config.discovery, {
      enabled: true,
      targets: ["192.0.2.0/24"],
      port_range: "1-65535",
      inspect_all_open_ports: true,
      auto_register: true,
      scanner: "nmap",
      include_loopback: true,
    });
    const save = vi.fn(async (value: Config) => value);
    const user = userEvent.setup();
    render(
      <SettingsPage
        config={config}
        operatorUrl="https://console.test"
        baseUrl="https://console.test/v1"
        save={save}
        onSignOut={() => {}}
      />,
    );
    expect(screen.getByText("Settings retained during upgrade.")).toBeVisible();
    const access = screen.getByRole("region", { name: "Saved access state" });
    expect(access).toHaveTextContent("Open administration");
    expect(access).toHaveTextContent("192.0.2.0/24");
    expect(access).toHaveTextContent("https://console.test");
    expect(access).toHaveTextContent("not user isolation");
    expect(access).toHaveTextContent(
      "Callers can submit model endpoints without signing in",
    );
    expect(access).toHaveTextContent("Automatic registration is on");
    await user.click(screen.getByRole("tab", { name: "Discovery" }));
    const discovery = screen.getByRole("region", {
      name: "Saved discovery state",
    });
    expect(discovery).toHaveTextContent("Automatic sweeps on");
    expect(discovery).toHaveTextContent("Ports 1-65535");
    expect(discovery).toHaveTextContent("Every open port receives HTTP");
    expect(discovery).toHaveTextContent("metadata POSTs");
    expect(discovery).toHaveTextContent("printers and other non-HTTP services");
    expect(discovery).toHaveTextContent(
      "receive requests allowed by caller policies",
    );
    // The Accounts tab is reachable by click and by arrow keys across all four.
    await user.click(screen.getByRole("tab", { name: "Accounts" }));
    const accounts = screen.getByRole("region", {
      name: "Saved accounts state",
    });
    expect(accounts).toBeVisible();
    expect(accounts).toHaveTextContent("User accounts off");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Billing" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Discovery" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Updates" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Access" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Updates" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps saved effects distinct from drafts and updates both pages after save", async () => {
    const initial = fixtureConfig();
    initial.discovery.targets = ["192.0.2.0/24"];
    const approvedPorts = [...initial.discovery.http_ports];
    const approvedSummary = `Only approved ports (${approvedPorts.join(", ")})`;
    const saved = vi.fn();
    function Console() {
      const [config, setConfig] = useState(initial);
      return (
        <SettingsPage
          config={config}
          operatorUrl={null}
          baseUrl="http://router.test/v1"
          onSignOut={() => {}}
          save={async (value) => {
            const next = { ...value, revision: value.revision + 1 };
            setConfig(next);
            saved(next);
            return next;
          }}
        />
      );
    }
    const user = userEvent.setup();
    render(<Console />);
    expect(
      screen.getByText(/Canonical address is not configured/),
    ).toBeVisible();
    expect(
      screen.queryByText("Settings retained during upgrade."),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Operator sign-in" }));
    const access = screen.getByRole("region", { name: "Saved access state" });
    expect(access).toHaveTextContent("Open administration");
    expect(
      screen.getByText("Changes below are not active until saved."),
    ).toBeVisible();
    expect(saved).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Save access settings" }),
    );
    await within(access).findByText("Operator sign-in required");
    await user.click(screen.getByRole("tab", { name: "Discovery" }));
    const discovery = screen.getByRole("region", {
      name: "Saved discovery state",
    });
    expect(discovery).toHaveTextContent("Operator authentication is required.");
    expect(discovery).toHaveTextContent("Automatic registration is off");
    await user.click(
      screen.getByRole("switch", { name: "Register discovered engines" }),
    );
    expect(discovery).toHaveTextContent("Automatic registration is off");
    expect(screen.getByText(/from Off to On/)).toHaveTextContent(
      "Automatic registration",
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await user.click(screen.getByRole("button", { name: "Save discovery" }));
    expect(saved).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Save discovery" }));
    await within(discovery).findByText(/Automatic registration is on/);
    expect(discovery).toHaveTextContent("Automatic sweeps off");
    expect(discovery).toHaveTextContent(approvedSummary);
    expect(saved.mock.calls[1][0].discovery.http_ports).toEqual(approvedPorts);
    expect(saved.mock.calls[1][0].security.client_auth_enabled).toBe(true);

    const ports = screen.getByRole("textbox", {
      name: /Ports approved for HTTP inspection/,
    });
    await user.clear(ports);
    expect(ports).toHaveValue("");
    expect(discovery).toHaveTextContent(approvedSummary);
    expect(saved).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Save discovery" }));
    await within(discovery).findByText(/No sweep ports receive HTTP requests/);
    expect(saved.mock.calls[2][0].discovery.http_ports).toEqual([]);
    expect(saved.mock.calls[2][0].discovery.auto_register).toBe(true);
    await user.click(screen.getByRole("tab", { name: "Access" }));
    expect(access).toHaveTextContent(
      "No sweep ports are approved for HTTP inspection",
    );
    expect(access).toHaveTextContent("Automatic registration is on");
  });
});

it("keeps a draft across settings tabs and explains who receives unkeyed access", async () => {
  const config = fixtureConfig();
  config.clients.push({
    id: "office",
    name: "Office",
    route_names: ["auto"],
    source_networks: ["192.0.2.0/24"],
    enabled: true,
    allow_network_auth: false,
    allow_direct_models: false,
    allow_cloud: false,
    engine_ids: [],
    model_patterns: ["*"],
  });
  mockJsonFetch(() => ({ accounts: [], devices: [] }));
  const save = vi.fn(async (value: Config) => value);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const user = userEvent.setup();
  render(
    <SettingsPage
      config={config}
      operatorUrl={null}
      baseUrl="https://router.test/v1"
      save={save}
      onSignOut={() => {}}
    />,
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: /Default unkeyed policy/ }),
    "office",
  );
  await user.click(screen.getByRole("tab", { name: "Billing" }));
  await user.click(screen.getByRole("tab", { name: "Access" }));
  expect(screen.getByText(/from None to Office/)).toBeVisible();
  expect(
    screen.getByText(/Apps without a key from 192\.0\.2\.0/),
  ).toHaveTextContent("auto");
  await user.click(
    screen.getByRole("button", { name: "Save access settings" }),
  );
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("192.0.2.0/24"));
  expect(save).not.toHaveBeenCalled();
});

it("offers idle reload before release notes and requires confirmation", async () => {
  const calls = mockJsonFetch((call) => {
    if (call.url === "/api/v1/reload")
      return {
        enabled: true,
        pending: call.method === "POST",
        generation: "first",
      };
    if (call.url === "/api/v1/updates")
      return { notes: "Release details", current: "1.0" };
    return { accounts: [], devices: [] };
  });
  const user = userEvent.setup();
  render(
    <SettingsPage
      initialSection="Updates"
      config={fixtureConfig()}
      operatorUrl={null}
      baseUrl="https://router.test/v1"
      save={vi.fn()}
      onSignOut={vi.fn()}
    />,
  );
  const button = await screen.findByRole("button", { name: "Reload router" });
  const notes = await screen.findByText("Release notes");
  expect(
    button.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.click(button);
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  confirm.mockReturnValue(true);
  await user.click(button);
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
});
