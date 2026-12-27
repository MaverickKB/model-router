import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { mockJsonFetch } from "../test-fixtures";
import { MailSettings } from "./MailSettings";

it("supports a test email before automatic delivery and keeps a stored password private", async () => {
  const saved = {
    enabled: false,
    host: "smtp.example.org",
    port: 587,
    security: "starttls",
    sender: "sender@example.org",
    username: "sender",
    password_saved: true,
    link_origin: "https://router.example.org",
  };
  const calls = mockJsonFetch((call) =>
    call.method === "GET" ? saved : { ...saved, enabled: true },
  );
  const user = userEvent.setup();
  const change = vi.fn();
  render(<MailSettings onChange={change} />);
  await user.click(await screen.findByText(/Email delivery \(SMTP\)/));
  expect(screen.getByLabelText(/^SMTP password/)).toHaveValue("");
  await user.type(
    screen.getByLabelText(/^Test recipient/),
    "reader@example.org",
  );
  await user.click(screen.getByRole("button", { name: "Send test email" }));
  expect(calls.at(-1)).toEqual({
    url: "/api/v1/smtp/test",
    method: "POST",
    body: { recipient: "reader@example.org" },
  });
  await user.click(
    screen.getByRole("switch", {
      name: "Email invitations and password resets",
    }),
  );
  expect(
    screen.getByRole("button", { name: "Send test email" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Save email settings" }));
  expect(await screen.findByText("Email settings saved.")).toBeVisible();
  expect(calls.at(-1)?.body).toMatchObject({ enabled: true, password: null });
  expect(calls.at(-1)?.body).not.toHaveProperty("password_saved");
  expect(change).toHaveBeenLastCalledWith({ ...saved, enabled: true });
  await user.selectOptions(screen.getByLabelText("Encryption"), "tls");
  expect(screen.getByLabelText("SMTP port")).toHaveValue(465);
  expect(screen.getByLabelText(/^SMTP password/)).toBeRequired();
});
