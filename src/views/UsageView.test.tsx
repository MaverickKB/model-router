import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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
        model: "DeepSeek-V4.1-Flash-1017",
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
    username: "ken",
    name: "Ken",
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
    render(
      <UsageView summary={summary()} accounts={[account()]} error="" />,
    );
    expect(screen.getByRole("heading", { name: "Usage" })).toBeVisible();
    expect(screen.getAllByText("Today").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1.5k").length).toBeGreaterThan(0);
    expect(screen.getByText("Lab laptop")).toBeVisible();
    expect(screen.getByText("DeepSeek-V4.1-Flash-1017")).toBeVisible();
    expect(screen.getByText("Ken")).toBeVisible();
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

  it("shows the error when the report cannot be read", () => {
    render(<UsageView summary={null} accounts={[]} error="Sign in required" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign in required");
  });
});
