import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { api, post } from "../api";
import { fixtureConfig } from "../test-fixtures";
import type { Config } from "../types";
import { newEngine } from "./defaults";
import { EngineEditor } from "./EngineEditor";

vi.mock("../api", () => ({ api: vi.fn(), post: vi.fn() }));

function edit(hasCredential = false) {
  const config = fixtureConfig();
  const engine = {
    ...newEngine(),
    name: "Serving API",
    base_url: "http://192.0.2.8:8000/v1",
    aliases: ["http://192.0.2.9:8000/v1"],
  };
  const other = newEngine();
  config.engines = [engine, other];
  const save = vi.fn(async (value: Config) => value);
  const close = vi.fn();
  vi.mocked(api).mockResolvedValue({
    engines: [{ ...engine, status: "available" }],
  });
  render(
    <EngineEditor
      initial={engine}
      hasCredential={hasCredential}
      models={[]}
      config={config}
      save={save}
      onClose={close}
    />,
  );
  const user = userEvent.setup();
  const url = screen.getByRole("textbox", { name: /^Preferred URL/ });
  const submit = screen.getByRole("button", { name: "Save changes" });
  return { user, url, submit, engine, other, close, save };
}

it("keeps a failed connection editable and corrects a typo without creating a routing alias or reordering engines", async () => {
  const { user, url, submit, engine, other, close, save } = edit();
  vi.mocked(api).mockResolvedValueOnce({
    engines: [{ ...engine, status: "offline", error: "Catalog HTTP 404" }],
  });
  await user.click(submit);
  expect(post).toHaveBeenCalledWith(`/api/v1/engines/${engine.id}/refresh`);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /Settings saved.*404.*API base URL/,
  );
  expect(close).not.toHaveBeenCalled();
  await user.clear(url);
  await user.type(url, "http://model.test:8000/v1");
  await user.click(submit);
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(save.mock.calls[1][0].engines).toEqual([
    { ...engine, base_url: "http://model.test:8000/v1" },
    other,
  ]);
});

it("retains the old address when requested", async () => {
  const { user, url, submit, engine, save } = edit();
  await user.clear(url);
  await user.type(url, "http://model.test:8000/v1");
  await user.click(screen.getByRole("button", { name: /^Keep http/ }));
  await user.click(submit);
  expect(save.mock.calls[0][0].engines[0].aliases).toEqual([
    ...engine.aliases,
    engine.base_url,
  ]);
});

it("keeps known addresses when switching between saved URLs", async () => {
  const { user, submit, engine, save } = edit();
  await user.selectOptions(
    screen.getByRole("combobox", { name: /^Choose a saved address/ }),
    engine.aliases[0],
  );
  await user.click(submit);
  expect(save.mock.calls[0][0].engines[0].aliases).toEqual([engine.base_url]);
});

it("keeps the form open on a declined discard, including Escape", async () => {
  const { user, url, close } = edit();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.type(url, "x");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  const dialog = screen.getByRole("dialog");
  const event = new Event("cancel", { cancelable: true });
  fireEvent(dialog, event);
  expect(event.defaultPrevented).toBe(true);
  expect(close).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(close).toHaveBeenCalledOnce();
});

it("asks before sending the saved provider credential to a changed address", async () => {
  const { user, url, submit, save } = edit(true);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.clear(url);
  await user.type(url, "https://different.test/v1");
  await user.click(submit);
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining("https://different.test/v1"),
  );
  expect(save).not.toHaveBeenCalled();
});
