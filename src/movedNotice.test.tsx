import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MovedNotice } from "./components/MovedNotice";
import { NEW_SITE_URL, OLD_SITE_URL } from "./site";
import { installBrowser } from "./testing/browser";
import type { CloudStatus } from "./store";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current }));

const BUTTON = "Go to the new address";
let browser: ReturnType<typeof installBrowser>;
let root: Root;
const retry = vi.fn();
const settle = () => act(async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async (signedIn: boolean) => {
  await act(async () => root.render(<MemoryRouter><MovedNotice signedIn={signedIn} /></MemoryRouter>));
  await settle();
};
const cloud = (status: CloudStatus, pendingCount = 0) => {
  store.current = { cloud: { status, pendingCount, retry }, session: { accountId: "user_alex" } };
};
const queue = (accountId: string, count: number) =>
  browser.database.rows.set(accountId, { accountId, revision: 1, outbox: Array.from({ length: count }, () => ({})), updatedAt: 0 });

beforeEach(() => {
  browser = installBrowser();
  browser.location.origin = OLD_SITE_URL;
  root = createRoot(browser.root);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the moved notice", () => {
  it("stays hidden everywhere except the old address", async () => {
    browser.location.origin = NEW_SITE_URL;
    cloud("synced");
    await render(true);
    expect(browser.text()).toBe("");
    await render(false);
    expect(browser.text()).toBe("");
  });

  it("offers the new address once everything is synced", async () => {
    cloud("synced");
    await render(true);
    await act(async () => browser.click(BUTTON));
    await settle();
    expect(browser.location.assign).toHaveBeenCalledWith(NEW_SITE_URL);
  });

  it.each<[CloudStatus, number, string]>([
    ["offline", 2, "2 changes not saved online yet"],
    ["offline", 0, "Connect to the internet"],
    ["saving", 1, "Saving 1 change."],
    ["connecting", 0, "Checking that everything is saved"],
    ["synced", 1, "Saving 1 change."],
    ["error", 1, "1 change not saved online yet"],
    ["error", 0, "Sync is paused"],
    ["conflict", 1, "decide what to do with the changes waiting there"],
  ])("holds people back while %s with %i unsent", async (status, pending, message) => {
    cloud(status, pending);
    await render(true);
    expect(browser.text()).toContain(message);
    expect(browser.text()).not.toContain(BUTTON);
  });

  it("does not leave while another tab has unsent changes", async () => {
    cloud("synced");
    queue("user_alex", 3);
    await render(true);
    await act(async () => browser.click(BUTTON));
    await settle();
    expect(browser.location.assign).not.toHaveBeenCalled();
    expect(browser.text()).toContain("Another FairShare tab has 3 changes");

    queue("user_alex", 0);
    await act(async () => browser.click(BUTTON));
    await settle();
    expect(browser.location.assign).toHaveBeenCalledWith(NEW_SITE_URL);
  });

  it("asks a signed-out visitor with unsent changes to sign in here first", async () => {
    queue("user_alex", 1);
    await render(false);
    expect(browser.text()).toContain("This browser has 1 change not saved online yet. Sign in here first");
    expect(browser.text()).not.toContain(BUTTON);
  });

  it("sends a signed-out visitor with nothing unsent to the new address", async () => {
    await render(false);
    expect(browser.text()).toContain("Sign in at fairshare.nhihadhassan.ca");
    expect(browser.text()).toContain(BUTTON);
  });
});
