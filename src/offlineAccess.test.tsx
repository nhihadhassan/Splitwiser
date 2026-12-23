import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineAccountRecord } from "./offline";
import { seedState } from "./seed";
import { installBrowser } from "./testing/browser";
import type { AuthorizedSnapshot, Expense, MutationCommand } from "./types";

const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@clerk/react", () => ({
  ClerkProvider: ({ children }: { children: unknown }) => children,
  SignIn: () => "Sign-in form",
  UserButton: () => null,
  useAuth: () => auth.current,
}));
// Stand in for the signed-in pages with a probe that exposes the store.
const probe = vi.hoisted(() => ({ store: null as unknown }));
vi.mock("./components/Layout", async () => {
  const { useStore } = await import("./store");
  return { Layout: () => { const store = useStore(); probe.store = store; return `LEDGER ${store.state.groups.map((group) => group.name).join()}`; } };
});

const { AuthenticatedProduct } = await import("./App");
type Store = ReturnType<typeof import("./store").useStore>;

const ALEX = "user_alex";
const SAM = "user_sam";
const tokenFor = (accountId: string) => `header.${btoa(JSON.stringify({ sub: accountId }))}.signature`;

let browser: ReturnType<typeof installBrowser>;
let root: Root;
let server: {
  revision: number;
  expenses: Expense[];
  reject: { path?: string; status: number; error: string } | null;
  requests: Array<{ path: string; accountId: string; command?: MutationCommand }>;
};
let endSession: () => void;

function snapshot(accountId: string): AuthorizedSnapshot {
  const state = seedState();
  return {
    revision: server.revision,
    updatedAt: "2026-12-22T00:00:00.000Z",
    state: { ...state, expenses: [...state.expenses, ...server.expenses] },
    session: {
      accountId, personId: accountId === ALEX ? "me" : "person-sam", role: "owner", displayName: accountId,
      capabilities: { manageInvites: true, manageAllGroups: true, reconcile: true, moderateSocial: true },
    },
  } as AuthorizedSnapshot;
}

function signIn(accountId: string) {
  auth.current = {
    isLoaded: true, isSignedIn: true, userId: accountId, sessionId: `session_${accountId}`,
    getToken: async () => tokenFor(auth.current.userId as string),
    signOut: vi.fn(async () => { endSession(); }),
  };
}

const settle = () => act(async () => { for (let turn = 0; turn < 15; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async () => {
  await act(async () => { root.render(<MemoryRouter><AuthenticatedProduct /></MemoryRouter>); });
  await settle();
};
const click = async (label: string) => { await act(async () => browser.click(label)); await settle(); };
const store = () => probe.store as Store;
const saved = (accountId = ALEX) => browser.database.rows.get(accountId) as OfflineAccountRecord | undefined;
const mutations = () => server.requests.filter((request) => request.path === "/api/mutations");

async function addExpense(id = "expense-offline") {
  const template = seedState().expenses[0];
  await act(async () => store().dispatch({ type: "addExpense", expense: { ...template, id, description: "Offline tacos" } }));
  await settle();
}

/** Signs in as Alex and queues one expense while offline. */
async function queueOfflineExpense() {
  signIn(ALEX);
  await render();
  expect(browser.text()).toContain("LEDGER");
  browser.navigator.onLine = false;
  await addExpense();
  browser.navigator.onLine = true;
  expect(saved()?.outbox).toHaveLength(1);
  expect(mutations()).toHaveLength(0);
}

beforeEach(() => {
  browser = installBrowser();
  probe.store = null;
  server = { revision: 5, expenses: [], reject: null, requests: [] };
  endSession = () => { auth.current = { ...auth.current, isSignedIn: false, userId: null, sessionId: null }; };
  root = createRoot(browser.root);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    const token = (init.headers as Record<string, string>).Authorization.slice("Bearer ".length);
    const accountId = (JSON.parse(atob(token.split(".")[1])) as { sub: string }).sub;
    const command = init.body ? JSON.parse(init.body as string) as MutationCommand : undefined;
    server.requests.push({ path, accountId, command });
    const { reject } = server;
    if (reject && (!reject.path || reject.path === path)) return Response.json({ error: reject.error }, { status: reject.status });
    if (command?.mutation.type === "addExpense") {
      server.expenses.push(command.mutation.expense);
      server.revision += 1;
    }
    return Response.json(snapshot(accountId));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("rejected requests with unsent changes", () => {
  it.each([
    [401, "Sign in is required."],
    [403, "This account does not have access to Splitwiser."],
  ])("a %i hides the ledger, keeps the queued expense, and syncs it once access returns", async (status, error) => {
    await queueOfflineExpense();
    server.reject = { status, error };
    await act(async () => store().cloud.retry());
    await settle();

    expect(browser.text()).not.toContain("LEDGER");
    expect(browser.text()).toContain("1 unsent change is still on this device");
    expect(saved()).toMatchObject({ accountId: ALEX, revision: 5, outbox: [{ mutation: { expense: { id: "expense-offline" } } }] });
    expect(saved()).not.toHaveProperty("state");
    expect(saved()).not.toHaveProperty("session");
    expect(server.expenses).toHaveLength(0);

    // Reopen the app from storage alone, as after closing the tab.
    await act(async () => root.unmount());
    root = createRoot(browser.root);
    server.reject = null;
    await render();
    expect(browser.text()).toContain("LEDGER");
    expect(server.expenses.map((expense) => expense.id)).toEqual(["expense-offline"]);
    expect(saved()?.outbox).toEqual([]);
  });

  it("keeps the queue when saving, rather than loading, is what gets a 401", async () => {
    signIn(ALEX);
    await render();
    server.reject = { path: "/api/mutations", status: 401, error: "Sign in is required." };
    await addExpense();
    expect(browser.text()).not.toContain("LEDGER");
    expect(saved()?.outbox).toHaveLength(1);
    server.reject = null;
    await click("Retry");
    expect(server.expenses).toHaveLength(1);
    expect(saved()?.outbox).toEqual([]);
  });

  it("removes every trace of the ledger when access is lost and nothing is unsent", async () => {
    signIn(ALEX);
    await render();
    expect(saved()?.state).toBeDefined();
    server.reject = { status: 403, error: "This account does not have access to Splitwiser." };
    await act(async () => store().cloud.refresh());
    await settle();
    expect(browser.text()).not.toContain("LEDGER");
    expect(saved()).toBeUndefined();
  });

  it("hides the ledger from an account whose place was claimed by someone else", async () => {
    await queueOfflineExpense();
    server.reject = { status: 409, error: "This person has already been claimed by another account." };
    await act(async () => store().cloud.refresh());
    await settle();
    expect(browser.text()).not.toContain("LEDGER");
    expect(saved()?.outbox).toHaveLength(1);
  });

  it("asks what to do, without locking the ledger, when only one change is refused", async () => {
    signIn(ALEX);
    await render();
    server.reject = { path: "/api/mutations", status: 403, error: "You are not a member of this group." };
    await addExpense();
    expect(browser.text()).toContain("LEDGER");
    expect(store().cloud).toMatchObject({ status: "conflict", pendingCount: 1 });
    expect(store().cloud.error).toContain("You are not a member of this group.");
    expect(saved()?.outbox).toHaveLength(1);

    await act(async () => store().cloud.useCloudVersion());
    await settle();
    expect(store().cloud).toMatchObject({ status: "synced", pendingCount: 0 });
    expect(saved()?.outbox).toEqual([]);
  });

  it("keeps the queue when the session expires", async () => {
    await queueOfflineExpense();
    endSession();
    await render();
    expect(browser.text()).toContain("Sign-in form");
    expect(saved()?.outbox).toHaveLength(1);
    expect(saved()).not.toHaveProperty("state");

    signIn(ALEX);
    await render();
    expect(server.expenses.map((expense) => expense.id)).toEqual(["expense-offline"]);
  });
});

describe("account switching", () => {
  it("never shows or sends one account's unsent changes as another", async () => {
    await queueOfflineExpense();
    endSession();
    await render();
    signIn(SAM);
    await render();
    expect(browser.text()).toContain("LEDGER");
    expect(store().cloud.pendingCount).toBe(0);
    expect(store().state.expenses.some((expense) => expense.id === "expense-offline")).toBe(false);
    expect(mutations()).toHaveLength(0);
    expect(saved(ALEX)?.outbox).toHaveLength(1);
    expect(saved(SAM)?.outbox).toEqual([]);

    endSession();
    await render();
    signIn(ALEX);
    await render();
    expect(mutations().map((request) => request.accountId)).toEqual([ALEX]);
  });

  it("refuses to send a queued change with another account's token mid-switch", async () => {
    await queueOfflineExpense();
    // Clerk has already switched, but React still shows the previous workspace.
    auth.current.userId = SAM;
    await act(async () => store().cloud.retry());
    await settle();
    expect(server.requests.some((request) => request.accountId === SAM)).toBe(false);
    expect(saved(ALEX)?.outbox).toHaveLength(1);
  });
});

describe("deliberate sign-out", () => {
  it("clears the device straight away when everything is saved", async () => {
    signIn(ALEX);
    await render();
    await act(async () => store().requestSignOut!());
    await settle();
    expect(auth.current.signOut).toHaveBeenCalledOnce();
    await render();
    expect(browser.text()).toContain("Sign-in form");
    expect(saved()).toBeUndefined();
  });

  it("warns first, and only deletes unsent changes once confirmed", async () => {
    await queueOfflineExpense();
    await act(async () => store().requestSignOut!());
    await settle();
    expect(browser.text()).toContain("1 change has not been saved online yet");
    expect(auth.current.signOut).not.toHaveBeenCalled();

    await click("Stay signed in");
    expect(browser.text()).not.toContain("not been saved online yet");
    expect(saved()?.outbox).toHaveLength(1);

    await act(async () => store().requestSignOut!());
    await settle();
    await click("Delete and sign out");
    await render();
    expect(auth.current.signOut).toHaveBeenCalledOnce();
    expect(browser.text()).toContain("Sign-in form");
    expect(saved()).toBeUndefined();
  });

  it("offers the same warned sign-out after access is rejected", async () => {
    await queueOfflineExpense();
    server.reject = { status: 403, error: "This account does not have access to Splitwiser." };
    await act(async () => store().cloud.retry());
    await settle();
    await click("Sign out");
    expect(browser.text()).toContain("1 change has not been saved online yet");
    await click("Delete and sign out");
    await render();
    expect(saved()).toBeUndefined();
  });

  it("deletes nothing if signing out fails", async () => {
    await queueOfflineExpense();
    auth.current.signOut = vi.fn(async () => { throw new Error("offline"); });
    // The provider reads signOut on render.
    await render();
    await act(async () => store().requestSignOut!());
    await settle();
    await click("Delete and sign out");
    expect(browser.text()).toContain("Could not sign out");
    expect(saved()?.outbox).toHaveLength(1);
  });
});
