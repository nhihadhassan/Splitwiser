import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudStatusBadge } from "./components/CloudStatusBadge";
import type { ParkedChange } from "./offline";
import { seedState } from "./seed";
import { installBrowser } from "./testing/browser";

const store = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("./store", () => ({ useStore: () => store.current }));

let browser: ReturnType<typeof installBrowser>;
let root: Root;
const retryParked = vi.fn(async () => undefined);
const discardParked = vi.fn(async () => undefined);
const expense = seedState().expenses[0];

function held(id: string, code: ParkedChange["code"], mutation: ParkedChange["command"]["mutation"], extra: Partial<ParkedChange> = {}): ParkedChange {
  return { command: { id, baseRevision: 1, createdAt: 1, mutation, label: `Label ${id}` }, code, reason: `Reason ${id}`, at: 1, ...extra };
}

async function open(parked: ParkedChange[]) {
  store.current = {
    state: seedState(),
    session: { role: "member" },
    photos: { waiting: [], problems: {} },
    cloud: { status: "conflict", error: null, lastSavedAt: null, pendingCount: parked.length, queuedCount: 0, parked, retry: vi.fn(), refresh: vi.fn(), retryParked, discardParked },
  };
  await act(async () => root.render(<CloudStatusBadge />));
  await act(async () => browser.click("Needs a choice"));
}

beforeEach(() => {
  browser = installBrowser();
  root = createRoot(browser.root);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("held changes in the sync dialog", () => {
  it("asks keep mine or theirs for that item only, hiding what was built on it", async () => {
    await open([
      held("one", "clash", { type: "updateExpense", expense }),
      held("two", "clash", { type: "deleteExpense", expenseId: expense.id }, { dependsOn: "one" }),
    ]);
    expect(browser.text()).toContain("Someone else changed this. Keep yours or theirs?");
    expect(browser.text()).toContain("1 later change depends on this one");
    expect(browser.text()).not.toContain("Label two");
    await act(async () => browser.click("Keep mine"));
    expect(retryParked).toHaveBeenCalledWith("one");
    await act(async () => browser.click("Keep theirs"));
    expect(discardParked).toHaveBeenCalledWith("one");
  });

  it("offers to add a removed item back", async () => {
    await open([held("one", "gone", { type: "updateExpense", expense: { ...expense, id: "missing" } })]);
    await act(async () => browser.click("Add it back"));
    expect(retryParked).toHaveBeenCalledWith("one");
  });

  it("gives the reason, with discard or try again", async () => {
    await open([held("one", "closed", { type: "addExpense", expense })]);
    expect(browser.text()).toContain("Reason one");
    await act(async () => browser.click("Try again"));
    await act(async () => browser.click("Discard"));
    expect(retryParked).toHaveBeenCalledWith("one");
    expect(discardParked).toHaveBeenCalledWith("one");
  });

  it("only offers discard for a delete of something already gone", async () => {
    await open([held("one", "gone", { type: "deleteExpense", expenseId: "missing" })]);
    expect(browser.text()).not.toContain("Try again");
    await act(async () => browser.click("Discard"));
    expect(discardParked).toHaveBeenCalledWith("one");
  });
});

describe("backups in the sync dialog", () => {
  const show = async (role: string) => {
    store.current = {
      state: seedState(), session: { role }, getToken: async () => "token", photos: { waiting: [], problems: {} },
      cloud: { status: "synced", error: null, lastSavedAt: null, pendingCount: 0, queuedCount: 0, parked: [], retry: vi.fn(), refresh: vi.fn(), retryParked, discardParked },
    };
    await act(async () => root.render(<CloudStatusBadge />));
    await act(async () => browser.click("Synced"));
  };

  it("offers them to the owner only", async () => {
    await show("member");
    expect(browser.text()).not.toContain("Backups");
    await act(async () => root.render(null));
    await show("owner");
    expect(browser.text()).toContain("Download a copy");
  });

  it("lists earlier copies, and says why when it can't", async () => {
    const fetchBackups = vi.fn(async () => Response.json({ backups: [{ slot: 7, savedAt: "2027-03-01T09:00:00.000Z", sizeBytes: 10 }] }));
    vi.stubGlobal("fetch", fetchBackups);
    await show("owner");
    await act(async () => browser.click("Show earlier copies"));
    expect(fetchBackups).toHaveBeenCalledWith("/api/backups", expect.objectContaining({ headers: { Authorization: "Bearer token" } }));
    expect(browser.text()).toContain("2027");
    fetchBackups.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => browser.click("Download a copy"));
    expect(browser.text()).toContain("Connect to the internet to open backups.");
  });
});
