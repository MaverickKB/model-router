import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Job } from "../types";
import { JobDialog } from "./JobDialog";

const job: Job = {
  id: "job-1",
  ts: 1700000000,
  client_id: "a3f1c2d4e5f60718293a4b5c6d7e8f90",
  client: "Alice",
  requested: "private",
  status: "completed",
  attempts: [],
  decision: { candidates: [], rejections: [] },
  stream: false,
};

it("shows an estimated token count and the account limit that refused a job", () => {
  const { unmount } = render(
    <JobDialog
      job={{
        ...job,
        usage: { prompt_tokens: 12, completion_tokens: 30, estimated: true },
      }}
      onClose={vi.fn()}
    />,
  );
  expect(
    screen.getByText("≈ 42 tokens (12 prompt + 30 completion)"),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Refused by account limit/)).toBeNull();
  unmount();
  render(
    <JobDialog
      job={{
        ...job,
        status: "limited",
        limit: { code: "token_budget_exceeded", retry_after: 120 },
      }}
      onClose={vi.fn()}
    />,
  );
  expect(
    screen.getByText("Refused by account limit: token_budget_exceeded"),
  ).toBeInTheDocument();
  expect(screen.queryByText(/tokens$/)).toBeNull();
});

it("shows the native job state and code without a routing decision", () => {
  const native: Job = {
    id: "native",
    ts: 101,
    protocol: "jevos_native",
    native_job_state: "unknown",
    status: "failed",
    code: "native_job_uncertain",
  };
  render(<JobDialog job={native} onClose={vi.fn()} />);
  expect(screen.getByText("unknown · native_job_uncertain")).toBeInTheDocument();
});

it("shows full reported caller identifiers separately from the observed socket owner", () => {
  const event: Job = {
    ...job,
    caller: {
      id: "observed",
      policy_id: null,
      name: "Shared account",
      source_address: "192.0.2.30",
      source_label: "Studio",
      software: "OpenAI/Python",
      reported_name: "Hermes",
      identity_basis: "account_key",
      last_seen: job.ts,
      last_path: "/v1/chat/completions",
      workload: {
        profile: "writer",
        platform: "cron",
        job_name: "Daily digest",
        job_id: "digest123",
        session_id: "cron_digest123_20261217_120000",
        conversation_id: "conversation_42",
        pid: "44",
        service: "agent-gateway.service",
        process: "hermes",
        observed_pid: "101",
      },
    },
  };
  render(<JobDialog job={event} onClose={vi.fn()} />);
  const expected = {
    "Reported session": "cron_digest123_20261217_120000",
    "Reported job ID": "digest123",
    "Reported conversation": "conversation_42",
    "Reported PID": "44",
    "Observed PID": "101",
    "Observed service": "agent-gateway.service",
  };
  for (const [label, value] of Object.entries(expected)) {
    expect(screen.getByText(label).nextElementSibling).toHaveTextContent(value);
  }
});

it("explains an orphaned request without treating detection as completion", () => {
  const orphan = {
    ...job,
    status: "orphaned",
    previous_status: "running",
    orphaned_at: job.ts + 172800,
  };
  render(<JobDialog job={orphan} onClose={vi.fn()} />);
  expect(screen.getByText(/no live owner for request job-1 on/)).toHaveTextContent(
    "Last known status was running. The final outcome is unknown.",
  );
  expect(screen.queryByText(/seconds/)).toBeNull();
});

it("offers a policy for a recognized key and a policy list for an unmatched caller", () => {
  const onPolicy = vi.fn();
  const caller = {
    id: "example",
    policy_id: "matched",
    name: "Sample policy",
    source_address: "192.0.2.20",
    software: "Sample client",
    reported_name: "Studio",
    identity_basis: "api_key" as const,
    last_seen: job.ts,
    last_path: "/v1/chat/completions",
  };
  const denied = { ...job, status: "denied", caller };
  const props = { onClose: vi.fn(), onPolicy };
  const { rerender } = render(<JobDialog job={denied} {...props} />);
  expect(screen.getByText(/Caller key recognized/)).toBeVisible();
  screen.getByRole("button", { name: "Review matched policy" }).click();
  expect(onPolicy).toHaveBeenCalledWith("matched");
  rerender(
    <JobDialog
      job={{ ...denied, caller: { ...caller, policy_id: null, identity_basis: "shared_access" } }}
      {...props}
    />,
  );
  expect(screen.getByText(/app’s API key field/)).toBeVisible();
  screen.getByRole("button", { name: "Review caller policies" }).click();
  expect(onPolicy).toHaveBeenLastCalledWith(undefined);
});

it("directs a refused account to account settings", () => {
  const onAccounts = vi.fn();
  render(
    <JobDialog
      job={{ ...job, status: "limited", limit: { code: "budget", retry_after: null } }}
      onClose={vi.fn()}
      onPolicy={vi.fn()}
      onAccounts={onAccounts}
    />,
  );
  screen.getByRole("button", { name: "Review accounts" }).click();
  expect(onAccounts).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: /policy/ })).toBeNull();
});
