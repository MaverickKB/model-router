import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { groupCallerSources } from "../caller-sources";
import { fixtureConfig } from "../test-fixtures";
import type { CallerUsageReport, Client, Config, ObservedCaller } from "../types";
import { ClientsView } from "./ClientsView";

function observation(
  id: string,
  fields: Partial<ObservedCaller> = {},
): ObservedCaller {
  return {
    id,
    name: "Unidentified caller",
    policy_id: null,
    source_address: "192.0.2.30",
    source_port: 50000,
    software: "python-requests/2.33.0",
    reported_name: "",
    identity_basis: "unassigned",
    last_seen: 1800000000,
    last_path: "/v1/chat/completions",
    ...fields,
  };
}

const policy: Client = {
  id: "household",
  name: "Household account",
  kind: "person",
  enabled: true,
  route_names: ["writing"],
  engine_ids: [],
  model_patterns: ["*"],
  allow_cloud: false,
  allow_direct_models: false,
  allow_network_auth: false,
  source_networks: [],
  has_key: true,
};

const usageReport: CallerUsageReport = {
  generated_at: 1800000100,
  accounting_since: 1799000000,
  callers: [
    {
      source_key: "addr:192.0.2.30",
      label: "192.0.2.30",
      login: "",
      first_seen: 1799000000,
      last_seen: 1800000000,
      day: {
        prompt_tokens: 1200,
        completion_tokens: 300,
        estimated_tokens: 0,
        requests: 5,
        total_tokens: 1500,
      },
      week: {
        prompt_tokens: 4000,
        completion_tokens: 900,
        estimated_tokens: 0,
        requests: 12,
        total_tokens: 4900,
      },
      month: {
        prompt_tokens: 8000,
        completion_tokens: 1800,
        estimated_tokens: 0,
        requests: 25,
        total_tokens: 9800,
      },
      all_time: {
        prompt_tokens: 12000,
        completion_tokens: 2500,
        estimated_tokens: 0,
        requests: 40,
        total_tokens: 14500,
      },
    },
  ],
};

function props(callers: ObservedCaller[], clients: Client[] = []) {
  return {
    config: { ...fixtureConfig(), clients },
    callers,
    clients,
    engines: [],
    activeClient: null,
    onSelect: vi.fn(),
    onDelete: vi.fn(),
    onRenameSource: vi.fn(async () => {}),
    save: vi.fn(async (config: Config) => config),
  };
}

it("selects one source across software and policies, with metadata collapsed inside its details", async () => {
  const input = props(
    [
      observation("requests", { source_port: 51001 }),
      observation("openai", {
        software: "OpenAI/Python/2.24.0",
        source_port: 51002,
        policy_id: policy.id,
        identity_basis: "api_key",
        identity_quality: "policy_key",
        name: policy.name,
      }),
      observation("other-source", { source_address: "192.0.2.31" }),
    ],
    [policy],
  );
  const { rerender } = render(<ClientsView {...input} />);
  const user = userEvent.setup();
  const source = screen.getByRole("button", {
    name: "Inspect source 192.0.2.30",
  });
  expect(
    screen.getAllByRole("button", { name: /^Inspect source/ }),
  ).toHaveLength(2);
  expect(source).toHaveAttribute("aria-pressed", "false");
  expect(
    screen.queryByText("Software: Python requests 2.33.0"),
  ).not.toBeInTheDocument();

  await user.tab();
  expect(screen.getByRole("button", { name: /Household account/ })).toHaveFocus();
  await user.tab();
  expect(source).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(source).toHaveAttribute("aria-pressed", "true");
  const details = screen.getByRole("region", {
    name: "Source details for 192.0.2.30",
  });
  expect(
    within(details).getAllByRole("heading", { name: "192.0.2.30" }),
  ).toHaveLength(1);
  const software = within(details).getByText("Software: OpenAI Python 2.24.0");
  expect(software).toBeVisible();
  expect(
    within(details).getByText(
      "Policy identified by request: Household account",
    ),
  ).toBeVisible();
  expect(within(details).getByText("192.0.2.30:51002")).not.toBeVisible();
  await user.click(software);
  expect(within(details).getByText("192.0.2.30:51002")).toBeVisible();
  expect(input.save).not.toHaveBeenCalled();

  rerender(
    <ClientsView
      {...input}
      callers={input.callers.map((caller) =>
        caller.id === "openai" ? { ...caller, source_port: 52000 } : caller,
      )}
    />,
  );
  expect(
    screen.getAllByRole("button", { name: "Inspect source 192.0.2.30" }),
  ).toHaveLength(1);
  expect(within(details).getByText("192.0.2.30:52000")).toBeVisible();

  await user.click(
    within(details).getByRole("button", {
      name: "Edit permission policy: Household account",
    }),
  );
  expect(input.onSelect).toHaveBeenLastCalledWith(policy);
  expect(input.save).not.toHaveBeenCalled();
});

it("shows declared names with metadata and keeps the same key on separate source addresses", async () => {
  const input = props(
    [
      observation("named-app", {
        name: "Writing assistant",
        reported_name: "Writing assistant",
        identity_quality: "self_reported",
        client_os: "macOS",
      }),
      observation("named-policy", {
        name: policy.name,
        identity_quality: "policy_key",
        identity_basis: "api_key",
        policy_id: policy.id,
        software: "OpenAI/Python/2.24.0",
      }),
      observation("same-key-another-source", {
        name: policy.name,
        identity_quality: "policy_key",
        identity_basis: "api_key",
        policy_id: policy.id,
        source_address: "192.0.2.31",
      }),
    ],
    [policy],
  );
  render(<ClientsView {...input} />);
  const user = userEvent.setup();
  expect(
    screen.getAllByRole("button", { name: /^Inspect source/ }),
  ).toHaveLength(2);
  await user.click(
    screen.getByRole("button", { name: "Inspect source Writing assistant" }),
  );
  const details = screen.getByRole("region", {
    name: "Source details for Writing assistant",
  });
  expect(within(details).getByText("Reported names")).toBeVisible();
  expect(
    within(details).getByText("Reported names").nextElementSibling,
  ).toHaveTextContent("Writing assistant");
  expect(within(details).getByText("Reported operating systems")).toBeVisible();
  expect(
    within(details).getByText(
      "Policy identified by request: Household account",
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /Inspect Writing assistant/ }),
  ).not.toBeInTheDocument();

  await user.click(
    screen.getByRole("button", { name: "Inspect source 192.0.2.31" }),
  );
  const other = screen.getByRole("region", {
    name: "Source details for 192.0.2.31",
  });
  expect(
    within(other).getByText("Policy identified by request: Household account"),
  ).toBeVisible();
});

it("retains the unknown-credential explanation inside the source request metadata", async () => {
  render(<ClientsView {...props([observation("requests")])} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "Inspect source 192.0.2.30" }),
  );
  await user.click(screen.getByText("Software: Python requests 2.33.0"));
  expect(
    screen.getByText(
      /supplied credentials did not identify a named permission policy/,
    ),
  ).toBeVisible();
  expect(screen.getByText(/Route settings determine access/)).toBeVisible();
});

it("orders sources by recency and their metadata by recency without changing observation records", () => {
  const callers = [
    observation("later-address", { source_address: "192.0.2.31" }),
    observation("older", { last_seen: 20 }),
    observation("latest-b", { last_seen: 30 }),
    observation("latest-a", { last_seen: 30 }),
  ];
  const original = structuredClone(callers);
  const grouped = groupCallerSources(callers);
  // Recency, not address. 192.0.2.31 was seen more recently than 192.0.2.30,
  // so it leads. Ordering by address put an unnamed numeric row from a host
  // that left days ago above the machines actually calling.
  expect(grouped.map((source) => source.address)).toEqual([
    "192.0.2.31",
    "192.0.2.30",
  ]);
  // Name the source rather than indexing by position: the list now leads with
  // whichever source was seen most recently, so position is not identity.
  const oldest = grouped.find((source) => source.address === "192.0.2.30")!;
  expect(oldest.callers.map((caller) => caller.id)).toEqual([
    "latest-a",
    "latest-b",
    "older",
  ]);
  expect(oldest.lastSeen).toBe(30);
  expect(callers).toEqual(original);
});

it("shows a friendly source name without hiding address evidence", async () => {
  const input = props([
    observation("macbook-older-address", {
      source_key: "device:workstation",
      source_label: "workstation.local",
      source_label_source: "reported_hostname",
      source_hostname: "workstation.local",
      source_identity_quality: "reported_device",
      source_address: "192.0.2.49",
      last_seen: 1799999900,
    }),
    observation("macbook-openai", {
      source_key: "device:workstation",
      source_label: "Lab workstation",
      source_label_source: "operator",
      source_hostname: "workstation.local",
      source_identity_quality: "reported_device",
      source_address: "192.0.2.50",
    }),
  ]);
  render(<ClientsView {...input} />);
  const user = userEvent.setup();

  await user.click(
    screen.getByRole("button", { name: "Inspect source Lab workstation" }),
  );

  const details = screen.getByRole("region", {
    name: "Source details for Lab workstation",
  });
  expect(
    within(details).getByRole("heading", { name: "Lab workstation" }),
  ).toBeVisible();
  expect(
    within(details).getByText("Observed addresses").nextElementSibling,
  ).toHaveTextContent("192.0.2.49, 192.0.2.50");
  expect(
    within(details).getByText("Hostname evidence").nextElementSibling,
  ).toHaveTextContent("workstation.local");
  expect(
    within(details).getByText("Association").nextElementSibling,
  ).toHaveTextContent("Caller-reported device identifier");
});

it("explains when a friendly name follows current network hardware evidence", async () => {
  const input = props([
    observation("studio-mac", {
      source_key: "hardware:workstation",
      source_label: "Studio Mac",
      source_label_source: "operator",
      source_identity_quality: "network_hardware",
      source_address: "192.0.2.50",
    }),
  ]);
  render(<ClientsView {...input} />);
  const user = userEvent.setup();

  await user.click(
    screen.getByRole("button", { name: "Inspect source Studio Mac" }),
  );

  const details = screen.getByRole("region", {
    name: "Source details for Studio Mac",
  });
  expect(
    within(details).getByText("Association").nextElementSibling,
  ).toHaveTextContent("Network-observed hardware identifier");
  expect(
    within(details).getByText("Association").nextElementSibling,
  ).toHaveTextContent("does not grant access");
});

it("saves caller source names through the source key", async () => {
  const input = props([
    observation("macbook-openai", {
      source_key: "addr:192.0.2.30",
      source_label: "workstation.local",
      source_label_source: "reported_hostname",
      source_hostname: "workstation.local",
      source_identity_quality: "address",
    }),
  ]);
  render(<ClientsView {...input} />);
  const user = userEvent.setup();

  await user.click(
    screen.getByRole("button", { name: "Inspect source workstation.local" }),
  );
  await user.clear(screen.getByLabelText("Friendly name"));
  await user.type(screen.getByLabelText("Friendly name"), "Lab workstation");
  await user.click(screen.getByRole("button", { name: "Save name" }));

  expect(input.onRenameSource).toHaveBeenCalledWith(
    "addr:192.0.2.30",
    "Lab workstation",
  );
});

it("keeps the existing friendly name and explains a failed save", async () => {
  const input = props([
    observation("macbook-openai", {
      source_key: "addr:192.0.2.30",
      source_label: "Lab workstation",
      source_label_source: "operator",
    }),
  ]);
  input.onRenameSource = vi.fn(async () => {
    throw new Error("The router did not save this name");
  });
  render(<ClientsView {...input} />);
  const user = userEvent.setup();

  await user.click(
    screen.getByRole("button", { name: "Inspect source Lab workstation" }),
  );
  await user.clear(screen.getByLabelText("Friendly name"));
  await user.type(screen.getByLabelText("Friendly name"), "New name");
  await user.click(screen.getByRole("button", { name: "Save name" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The router did not save this name",
  );
  expect(screen.getByLabelText("Friendly name")).toHaveValue("Lab workstation");
});

it("uses discovered hostnames as display evidence while staying address-bound", async () => {
  const input = props([
    observation("discovered", {
      source_key: "addr:192.0.2.30",
      source_label: "workstation.local",
      source_label_source: "discovered_hostname",
      source_hostname: "workstation.local",
      source_identity_quality: "address",
    }),
  ]);
  render(<ClientsView {...input} />);
  const user = userEvent.setup();

  const card = screen.getByRole("button", {
    name: "Inspect source workstation.local",
  });
  expect(card).toHaveTextContent("Discovered hostname");
  await user.click(card);

  const details = screen.getByRole("region", {
    name: "Source details for workstation.local",
  });
  expect(
    within(details).getByText("Association").nextElementSibling,
  ).toHaveTextContent("Address-bound");
  expect(
    within(details).getByText("Association").nextElementSibling,
  ).toHaveTextContent("current, unique network hardware identifier");
  expect(
    within(details).getByText("Hostname evidence").nextElementSibling,
  ).toHaveTextContent("workstation.local");
});

it("has an explicit empty state without inventing connected clients", () => {
  render(<ClientsView {...props([])} />);
  expect(screen.getByText("No caller traffic yet.")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /^Inspect source/ }),
  ).not.toBeInTheDocument();
});

it("an account caller shows User account and no edit button", async () => {
  const input = props(
    [
      observation("observed-account", {
        policy_id: "a3f1c2d4e5f60718293a4b5c6d7e8f90",
        account_id: "a3f1c2d4e5f60718293a4b5c6d7e8f90",
        key_id: "key-1",
        device_id: null,
        name: "Alice · laptop",
        source_address: "192.0.2.40",
        source_port: 51010,
        identity_quality: "transport_only",
        identity_basis: "account_key",
      }),
    ],
    [policy],
  );
  render(<ClientsView {...input} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "Inspect source 192.0.2.40" }),
  );
  const details = screen.getByRole("region", {
    name: "Source details for 192.0.2.40",
  });
  await user.click(
    within(details).getByText("Software: Python requests 2.33.0"),
  );
  expect(
    within(details).getAllByText("User account (Settings › Accounts)"),
  ).toHaveLength(2);
  expect(
    within(details).queryByText(/Policy identified by request/),
  ).not.toBeInTheDocument();
  expect(
    within(details).queryByRole("button", { name: /^Edit permission policy/ }),
  ).not.toBeInTheDocument();
});

it("leads with a CIDR client name, keeps the IP secondary, and shows reported agent evidence", () => {
  const namedPolicy = {
    ...policy,
    name: "Lab Mac",
    source_networks: ["192.0.2.0/24"],
  };
  render(
    <ClientsView
      {...props(
        [
          observation("named", {
            reported_name: "Sample agent",
            client_family: "OpenAI Python",
            identity_quality: "self_reported",
            last_seen: Date.now() / 1000 - 3 * 86400,
          }),
        ],
        [namedPolicy],
      )}
    />,
  );
  const card = screen.getByRole("button", { name: "Inspect source Lab Mac" });
  expect(card.querySelector("strong")).toHaveTextContent(
    "Lab Mac · Sample agent",
  );
  expect(within(card).getByText(/192\.0\.2\.30/)).toBeVisible();
  expect(card).toHaveTextContent("OpenAI Python");
  expect(card).toHaveTextContent("Self-reported label");
  expect(card).toHaveTextContent("Last seen 3 days ago");
});

it("labels an unknown address honestly and states when no agent identity was reported", () => {
  render(<ClientsView {...props([observation("unknown")])} />);
  const card = screen.getByRole("button", {
    name: "Inspect source 192.0.2.30",
  });
  expect(card.querySelector("strong")).toHaveTextContent("192.0.2.30");
  expect(card).toHaveTextContent("Unrecognized source");
  expect(card).toHaveTextContent("No agent identity reported");
  expect(card).not.toHaveTextContent("Unidentified caller");
});

it("uses a reported hostname without changing the source key", () => {
  const callers = [
    observation("mac", {
      source_address: "198.51.100.45",
      source_hostname: "Alex’s laptop",
    }),
  ];
  render(<ClientsView {...props(callers)} />);
  const card = screen.getByRole("button", {
    name: "Inspect source Alex’s laptop",
  });
  expect(card.querySelector("strong")).toHaveTextContent(
    "Alex’s laptop",
  );
  expect(card).toHaveTextContent("198.51.100.45");
  expect(groupCallerSources(callers)[0].key).toBe("addr:198.51.100.45");
});

it("uses the most specific unique CIDR name and leaves equal-prefix conflicts unnamed", () => {
  const callers = [observation("cidr")];
  const broad = {
    ...policy,
    id: "broad",
    name: "Lab",
    source_networks: ["192.0.2.0/24"],
  };
  const exact = {
    ...policy,
    id: "exact",
    name: "Desk",
    source_networks: ["192.0.2.30/32"],
  };
  expect(groupCallerSources(callers, [broad, exact])[0].displayName).toBe(
    "Desk",
  );
  expect(
    groupCallerSources(callers, [
      exact,
      { ...exact, id: "conflict", name: "Other" },
    ])[0].displayName,
  ).toBe("192.0.2.30");
  expect(
    groupCallerSources(
      [observation("outside", { source_address: "192.0.3.30" })],
      [broad],
    )[0].displayName,
  ).toBe("192.0.3.30");
});

it("matches compressed IPv6 CIDRs without using malformed networks", () => {
  const callers = [observation("v6", { source_address: "2001:db8::30" })];
  const network = { ...policy, source_networks: ["bad/64", "2001:db8::/64"] };
  expect(groupCallerSources(callers, [network])[0].displayName).toBe(
    policy.name,
  );
  expect(
    groupCallerSources(
      [observation("other", { source_address: "2001:db9::30" })],
      [network],
    )[0].displayName,
  ).toBe("2001:db9::30");
});

it("leads with a reported agent name when no client or hostname is known", () => {
  render(
    <ClientsView
      {...props([
        observation("reported", {
          reported_name: "Lab agent",
          identity_quality: "self_reported",
        }),
      ])}
    />,
  );
  const card = screen.getByRole("button", { name: "Inspect source Lab agent" });
  expect(card.querySelector("strong")).toHaveTextContent(/^Lab agent$/);
  expect(card).toHaveTextContent("192.0.2.30");
  expect(card).toHaveTextContent("Self-reported label");
  expect(card).not.toHaveTextContent("No agent identity reported");
});
it("does not invent a name for an address from a historic host snapshot", () => {
  expect(
    groupCallerSources([
      observation("unknown-tailnet", { source_address: "198.51.100.45" }),
    ])[0].displayName,
  ).toBe("198.51.100.45");
});


it("shows day, week, 30 day and all-time totals for each caller", () => {
  const input = props([observation("requests")]);
  render(<ClientsView {...input} usage={usageReport} />);
  expect(screen.getByText("Token usage")).toBeVisible();
  expect(screen.getByText("1,500")).toBeVisible();
  expect(screen.getByText("4,900")).toBeVisible();
  expect(screen.getByText("9,800")).toBeVisible();
  expect(screen.getByText("14,500")).toBeVisible();
  expect(screen.getByText(/All time 14.5k tokens/)).toBeVisible();
});

it("shows the selected caller's usage breakdown", async () => {
  const input = props([observation("requests")]);
  render(<ClientsView {...input} usage={usageReport} />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: "Inspect source 192.0.2.30" }),
  );
  const details = screen.getByRole("region", {
    name: "Source details for 192.0.2.30",
  });
  expect(within(details).getByText("Token usage")).toBeVisible();
  expect(within(details).getByText("Day")).toBeVisible();
  expect(within(details).getByText("Week")).toBeVisible();
  expect(within(details).getByText("30 days")).toBeVisible();
  expect(within(details).getAllByText("All time").length).toBeGreaterThan(0);
  expect(within(details).getByText("12,000")).toBeVisible();
  expect(within(details).getByText("14,500")).toBeVisible();
});
