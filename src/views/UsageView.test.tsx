import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import userEvent from "@testing-library/user-event";
import { UsageView } from "./UsageView";
import type { AccountSummary, UsageSummary } from "../types";

function totals(value: number) {
  return {
    prompt_tokens: value,
    completion_tokens: 0,
    estimated_tokens: 0,
    requests: 1,
    total_tokens: value,
  };
}

function charge(currency: string, value: number) {
  return {
    prompt_cost: value,
    completion_cost: 0,
    estimated_cost: 0,
    total_cost: value,
    currency,
    priced_tokens: 1000,
    unpriced_tokens: 0,
    day: value,
    week: value,
    month: value,
    all_time: value,
  };
}

function summary(): UsageSummary {
  return {
    generated_at: 1800000000,
    accounting_since: 1790000000,
    currency: "USD",
    totals: {
      day: totals(1500),
      week: totals(2500),
      month: totals(3500),
      all_time: totals(4500),
    },
    charge: charge("USD", 0.5),
    models: [
      {
        model: "example-chat-2",
        day: totals(1500),
        week: totals(2500),
        month: totals(3500),
        all_time: totals(4500),
      },
    ],
    callers: [
      {
        id: "name:lab laptop",
        name: "Lab laptop",
        basis: "named",
        sources: ["addr:192.0.2.10"],
        addresses: ["192.0.2.10"],
        logins: [],
        day: totals(1500),
        week: totals(2500),
        month: totals(3500),
        all_time: totals(4500),
        account_ranges: null,
        models: [],
        charge: charge("USD", 0.5),
      },
    ],
  };
}

function account(): AccountSummary {
  return {
    id: "a1",
    username: "alex",
    name: "Alex",
    level_id: "l1",
    status: "active",
    created: 1790000000,
    activated_at: 1790000100,
    last_login: 1800000000,
    activation_pending: false,
    activation_expires: null,
    key_count: 2,
    device_count: 1,
    usage: {
      window_start: 1799990000,
      window_seconds: 86400,
      max_tokens: 100000,
      used: 4000,
      reserved: 0,
      active_requests: 1,
      max_concurrency: 4,
      resets_at: 1800080000,
    },
  };
}

describe("UsageView", () => {
  it("renders totals, per-caller tokens, per-model rows and accounts", () => {
    render(<UsageView summary={summary()} accounts={[account()]} error="" />);
    expect(screen.getByRole("heading", { name: "Usage" })).toBeVisible();
    expect(screen.getAllByText("Today").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1.5k").length).toBeGreaterThan(0);
    expect(screen.getByText("Lab laptop")).toBeVisible();
    expect(screen.getByText("example-chat-2")).toBeVisible();
    expect(screen.getByText("Alex")).toBeVisible();
    expect(screen.getByText("4,000 / 100,000")).toBeVisible();
    expect(screen.getAllByText(/USD 0.5000/).length).toBeGreaterThan(0);
  });

  it("says prices are missing when no currency is configured", () => {
    const value = summary();
    value.currency = "";
    value.charge = charge("", 0);
    render(<UsageView summary={value} accounts={[]} error="" />);
    expect(screen.getByText(/No prices are set/)).toBeVisible();
  });

  it("keeps dates, caller activity and charges aligned with the selected UTC period", async () => {
    const user = userEvent.setup();
    const value = summary();
    value.callers[0].week.requests = 8;
    value.callers[0].charge.week = 0.000025;
    value.models[0].priced = false;
    render(<UsageView summary={value} accounts={[]} error="" />);
    expect(
      screen.getByText("2027-01-15 00:00:00 to 2027-01-15 08:00:00 UTC"),
    ).toBeVisible();
    expect(screen.getByText("No price set")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "7 days" }));
    expect(
      screen.getByText("2027-01-09 00:00:00 to 2027-01-15 08:00:00 UTC"),
    ).toBeVisible();
    const caller = within(screen.getByRole("row", { name: /Lab laptop/ }));
    expect(caller.getByText("2,500")).toBeVisible();
    expect(caller.getByText("8")).toHaveAttribute("data-label", "Requests");
    expect(caller.getByText("USD 0.000025")).toHaveAttribute(
      "data-label",
      "Est. charge",
    );
    expect(
      screen.getByText("2,500 tokens without a matching price"),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "All time" }));
    expect(
      screen.getByText(
        /Models and estimated charges cover the last 30 UTC days/,
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Models (30 days)" }),
    ).toBeVisible();
    expect(caller.getByText("4,500")).toBeVisible();
  });

  it("distinguishes current attempts, successful responses with tokens and policy tests", () => {
    const value = summary();
    value.callers[0].name = "Console tests";
    value.callers[0].basis = "console";
    const usage = { prompt_tokens: 5, completion_tokens: 8, estimated: false };
    render(
      <UsageView
        summary={value}
        accounts={[]}
        error=""
        events={[
          { id: "1", ts: 1, status: "denied" },
          { id: "2", ts: 2, status: "cancelled", usage },
          { id: "3", ts: 3, status: "completed" },
          {
            id: "4",
            ts: 4,
            status: "completed",
            usage,
            caller: {
              id: "console",
              name: "Console",
              identity_basis: "operator_test",
              source_address: "127.0.0.1",
              software: "",
              reported_name: "",
              policy_id: "test",
              request_count: 1,
              last_seen: 4,
              last_path: "/api/v1/try-route",
            },
          },
          { id: "4", ts: 4, status: "running" },
        ]}
      />,
    );
    expect(
      screen.getByText("4 attempts · 1 completed with tokens · 1 console test"),
    ).toBeVisible();
    expect(screen.getByText("Operator policy previews")).toBeVisible();
    expect(screen.getByText("Requests using tokens")).toBeVisible();
  });

  it("shows the error when the report cannot be read", () => {
    render(<UsageView summary={null} accounts={[]} error="Sign in required" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign in required");
  });
});

it("reports separate service totals for the selected period", async () => {
  const data = summary();
  data.services = [
    {
      id: "service-a",
      name: "Clinic automation",
      day: totals(11),
      week: totals(88),
      month: totals(120),
      all_time: totals(200),
    },
  ];
  render(<UsageView summary={data} accounts={[]} error="" />);
  const services = within(
    screen.getByRole("region", { name: "Administrative services" }),
  );
  expect(services.getByText("Clinic automation")).toBeVisible();
  expect(services.getByText("11")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "7 days" }));
  expect(services.getByText("88")).toBeVisible();
});
