import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Job } from "../types";
import { TrafficView } from "./TrafficView";

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ active: false, entries: 0 }),
      }),
    ),
  );
}

const job: Job = {
  id: "traffic-tokens",
  ts: 1700000000,
  client_id: "client-a",
  client: "Shared access",
  requested: "auto",
  status: "completed",
  attempts: [],
  decision: { candidates: [], rejections: [] },
  stream: true,
  performance: {
    stream: true,
    upstream_ms: 1200,
    first_chunk_ms: 400,
    generation_ms: 800,
    completion_tokens: 321,
    tokens_estimated: false,
    tokens_per_second: 40.1,
  },
};

it("shows completion tokens from performance when no usage block exists", () => {
  stubFetch();
  render(<TrafficView events={[job]} engines={[]} onSelect={vi.fn()} />);
  expect(screen.getByText("321 out")).toBeInTheDocument();
});

it("shows prompt plus completion when a usage block exists", () => {
  stubFetch();
  render(
    <TrafficView
      events={[
        {
          ...job,
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 340,
            estimated: false,
          },
        },
      ]}
      engines={[]}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getByText("1,540")).toBeInTheDocument();
});

it("marks an estimated usage total", () => {
  stubFetch();
  render(
    <TrafficView
      events={[
        {
          ...job,
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 340,
            estimated: true,
          },
        },
      ]}
      engines={[]}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getByText("≈ 1,540")).toBeInTheDocument();
});

it("marks token counts that are estimates", () => {
  stubFetch();
  render(
    <TrafficView
      events={[
        {
          ...job,
          performance: {
            ...job.performance!,
            completion_tokens: 40,
            tokens_estimated: true,
          },
        },
      ]}
      engines={[]}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getByText("≈ 40 out")).toBeInTheDocument();
});

it("shows native outcomes without routing attempts", () => {
  stubFetch();
  const native: Job = {
    id: "native",
    ts: 1700000000,
    protocol: "jevos_native",
    model: "example",
    status: "failed",
    code: "native_job_uncertain",
  };
  render(<TrafficView events={[job, native]} engines={[]} onSelect={vi.fn()} />);
  expect(screen.getByText("native_job_uncertain")).toBeInTheDocument();
});

it("finds automation and session metadata and opens the exact caller without indexing hints", async () => {
  stubFetch();
  const onSelect = vi.fn();
  const cron: Job = {
    ...job,
    caller: {
      id: "client",
      name: "Shared account",
      account_id: "shared",
      policy_id: null,
      source_address: "192.0.2.1",
      source_label: "Studio",
      software: "OpenAI/Python",
      reported_name: "Hermes",
      identity_basis: "account_key",
      identity_hints: { private: "unexpected-value" },
      last_seen: job.ts,
      last_path: "/v1/chat/completions",
      workload: {
        profile: "writer",
        platform: "cron",
        job_name: "Nightly report",
        job_id: "job-0214",
        session_id: "cron_0214_20261217_015930",
        service: "scheduler.service",
        observed_pid: "32152",
      },
    },
  };
  render(<TrafficView events={[cron]} engines={[]} onSelect={onSelect} />);
  const user = userEvent.setup();
  const search = screen.getByRole("textbox", { name: "Search traffic" });
  for (const query of ["studio", "writer", "job-0214", "scheduler.service", "32152", "cron_0214_20261217_015930"]) {
    await user.clear(search);
    await user.type(search, query);
    expect(screen.getByRole("button", { name: /Nightly report/ })).toBeVisible();
  }
  await user.click(screen.getByRole("button", { name: /Nightly report/ }));
  expect(onSelect).toHaveBeenCalledWith(cron);
  await user.clear(search);
  await user.type(search, "unexpected-value");
  expect(screen.getByText("No requests match this filter.")).toBeVisible();
});

it("filters router phases and keeps orphaned requests out of active traffic", async () => {
  stubFetch();
  const events = ["orphaned", "waiting", "recovering", "routing", "running"].map(
    (status) => ({ ...job, id: status, status }),
  );
  events.push({ ...events[0], status: "running" });
  render(<TrafficView events={events} engines={[]} onSelect={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Active" }));
  expect(screen.queryByText("orphaned")).not.toBeInTheDocument();
  expect(screen.getAllByRole("row")).toHaveLength(5);
  for (const filter of ["Running", "Waiting", "Recovering", "Routing", "Orphaned"]) {
    await user.click(screen.getByRole("button", { name: filter }));
    expect(screen.getByText(filter.toLowerCase())).toBeVisible();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  }
  await user.click(screen.getByRole("button", { name: "Errors" }));
  expect(screen.getByText("orphaned")).toBeVisible();
});

it("keeps denied route, HTTP result, reason and key evidence together, with full-row inspection", async () => {
  stubFetch();
  const denied: Job = {
    ...job,
    status: "denied",
    http_status: 403,
    caller: {
      id: "observed",
      policy_id: null,
      name: "Unkeyed connection",
      source_address: "192.0.2.10",
      software: "Example",
      reported_name: "Example app",
      identity_basis: "shared_access",
      last_seen: job.ts,
      last_path: "/v1/chat/completions",
    },
    decision: {
      candidates: [],
      rejections: [],
      error: "Route is outside the client's allowlist",
    },
  };
  const test: Job = {
    ...job,
    id: "check",
    caller: { ...denied.caller!, identity_basis: "operator_test" },
  };
  const onSelect = vi.fn();
  render(<TrafficView events={[test, denied]} engines={[]} onSelect={onSelect} />);
  const user = userEvent.setup();
  expect(screen.getByText("Console policy test")).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Search traffic" }), "403");
  expect(screen.queryByText("Console policy test")).toBeNull();
  expect(screen.getByText("No caller key supplied")).toBeVisible();
  expect(screen.getByText("auto")).toBeVisible();
  expect(screen.getByText(/lacks permission for the requested route/)).toBeVisible();
  expect(screen.getByText(/1 of 2 recent requests/)).toBeVisible();
  await user.click(screen.getByText("HTTP 403"));
  expect(onSelect).toHaveBeenCalledWith(denied);
  expect(screen.getByRole("button", { name: "Start capture" })).not.toBeVisible();
});

it("requires confirmation before starting a payload capture", async () => {
  stubFetch();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<TrafficView events={[]} engines={[]} onSelect={vi.fn()} />);
  const user = userEvent.setup();
  await user.click(screen.getByText(/Advanced · Debug capture/));
  await user.click(screen.getByRole("button", { name: "Start capture" }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalledWith("/api/v1/debug/start", expect.anything());
  confirm.mockRestore();
});
