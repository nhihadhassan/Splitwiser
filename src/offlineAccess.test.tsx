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
  useClerk: () => ({ status: auth.current.status ?? (auth.current.isLoaded ? "ready" : "loading") }),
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
  reject: { path?: string; status: number; error: string; code?: string } | null;
  requests: Array<{ path: string; accountId: string; command?: MutationCommand }>;
  /** A group someone else has closed. */
  closed?: string;
};
let endSession: () => void;

function snapshot(accountId: string): AuthorizedSnapshot {
  const state = seedState();
  return {
    revision: server.revision,
    updatedAt: "2026-12-22T00:00:00.000Z",
    state: {
      ...state,
      groups: state.groups.map((group) => group.id === server.closed ? { ...group, status: "closed" as const, closedAt: 9 } : group),
      expenses: [...state.expenses, ...server.expenses],
    },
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

/** The same person after the move to Clerk's live setup: a new Clerk ID, the earlier one kept in the token. */
function signInMoved(sessionClaims: object | null = { sub: "user_new", userId: ALEX }) {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_live_example");
  signIn("user_new");
  auth.current = {
    ...auth.current, sessionClaims,
    getToken: async () => `header.${btoa(JSON.stringify({ sub: "user_new", userId: ALEX }))}.signature`,
  };
}

const settle = () => act(async () => { for (let turn = 0; turn < 15; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async (path = "/") => {
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><AuthenticatedProduct /></MemoryRouter>); });
  await settle();
};
/** Closes the app and opens it again, keeping what is on the device. */
const reopen = async (path?: string) => {
  await act(async () => root.unmount());
  probe.store = null;
  root = createRoot(browser.root);
  await render(path);
};
const click = async (label: string) => { await act(async () => browser.click(label)); await settle(); };
const store = () => probe.store as Store;
const saved = (accountId = ALEX) => browser.database.rows.get(accountId) as OfflineAccountRecord | undefined;
const parkedRows = (accountId = ALEX) => (browser.database.rows.get(`parked:${accountId}`) as OfflineAccountRecord | undefined)?.parked ?? [];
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
    const claims = JSON.parse(atob(token.split(".")[1])) as { sub: string; userId?: string };
    const accountId = claims.userId ?? claims.sub;
    const command = init.body ? JSON.parse(init.body as string) as MutationCommand : undefined;
    server.requests.push({ path, accountId, command });
    const { reject } = server;
    if (reject && (!reject.path || reject.path === path)) return Response.json({ error: reject.error, code: reject.code }, { status: reject.status });
    if (command?.mutation.type === "addExpense") {
      server.expenses.push({ ...command.mutation.expense, lastChangeId: command.id });
      server.revision += 1;
    }
    if (path === `/api/state?since=${server.revision}`) return Response.json({ unchanged: true });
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
    expect(store().cloud.parked).toMatchObject([{ reason: "You are not a member of this group.", code: "forbidden" }]);
    expect(parkedRows()).toHaveLength(1);

    await act(async () => store().cloud.discardParked(store().cloud.parked[0].command.id));
    await settle();
    expect(store().cloud).toMatchObject({ status: "synced", pendingCount: 0 });
    expect(saved()?.outbox).toEqual([]);
    expect(parkedRows()).toHaveLength(0);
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

describe("held changes", () => {
  const trip = () => store().state.expenses.find((item) => item.id === seedState().expenses[0].id)!;
  /** Alex edits offline; meanwhile someone else's version lands, so the server says clash. */
  async function clash() {
    signIn(ALEX);
    await render();
    browser.navigator.onLine = false;
    await act(async () => store().dispatch({ type: "updateExpense", expense: { ...trip(), description: "Mine" } }));
    await settle();
    browser.navigator.onLine = true;
    server.expenses = [];
    server.reject = { path: "/api/mutations", status: 409, error: "Someone else changed this.", code: "clash" };
    await act(async () => store().cloud.retry());
    await settle();
  }

  it("shows theirs, and sends mine again as a new change only when chosen", async () => {
    await clash();
    expect(store().cloud).toMatchObject({ status: "conflict", pendingCount: 1, queuedCount: 0 });
    expect(trip().description).not.toBe("Mine");
    const [refused] = mutations();
    server.reject = null;
    await act(async () => store().cloud.retryParked(store().cloud.parked[0].command.id));
    await settle();
    const resent = mutations()[1].command!;
    expect(resent.id).not.toBe(refused.command!.id);
    expect(resent).toMatchObject({ basedOnChangeId: "none", mutation: { type: "updateExpense", expense: { description: "Mine" } } });
    expect(store().cloud).toMatchObject({ pendingCount: 0, parked: [] });
  });

  it("drops mine when theirs is chosen", async () => {
    await clash();
    server.reject = null;
    await act(async () => store().cloud.discardParked(store().cloud.parked[0].command.id));
    await settle();
    expect(store().cloud.pendingCount).toBe(0);
    expect(mutations()).toHaveLength(1);
  });

  it("keeps them across a reload, lost access, account switching and the sign-out warning", async () => {
    await clash();
    server.reject = { status: 403, error: "This account does not have access to Splitwiser." };
    await act(async () => store().cloud.refresh());
    await settle();
    expect(browser.text()).toContain("1 unsent change is still on this device");

    server.reject = null;
    endSession();
    await render();
    signIn(SAM);
    await render();
    expect(store().cloud.pendingCount).toBe(0);
    endSession();
    await render();
    await act(async () => root.unmount());
    root = createRoot(browser.root);
    signIn(ALEX);
    await render();
    expect(store().cloud).toMatchObject({ status: "conflict", pendingCount: 1 });
    await act(async () => store().requestSignOut!());
    await settle();
    expect(browser.text()).toContain("1 change has not been saved online yet");
    await click("Delete and sign out");
    await render();
    expect(parkedRows()).toEqual([]);
  });

  it("never reopens a closed trip by retrying an older group edit", async () => {
    signIn(ALEX);
    await render();
    browser.navigator.onLine = false;
    const group = store().state.groups.find((item) => item.id === "group-coast")!;
    await act(async () => store().dispatch({ type: "updateGroup", group: { ...group, name: "Renamed" } }));
    await settle();
    browser.navigator.onLine = true;
    server.closed = "group-coast";
    server.reject = { path: "/api/mutations", status: 409, error: "Someone else changed this.", code: "clash" };
    await act(async () => store().cloud.retry());
    await settle();
    server.reject = null;
    await act(async () => store().cloud.retryParked(store().cloud.parked[0].command.id));
    await settle();
    expect(mutations()[1].command).toMatchObject({ mutation: { type: "updateGroup", group: { name: "Renamed", status: "closed" } } });
  });

  it("offers to add back a cost someone removed", async () => {
    signIn(ALEX);
    server.expenses = [{ ...seedState().expenses[0], id: "expense-removed" }];
    await render();
    browser.navigator.onLine = false;
    const item = store().state.expenses.find((expense) => expense.id === "expense-removed")!;
    await act(async () => store().dispatch({ type: "updateExpense", expense: { ...item, description: "Still mine" } }));
    await settle();
    browser.navigator.onLine = true;
    server.expenses = [];
    server.reject = { path: "/api/mutations", status: 404, error: "This was removed on another device.", code: "gone" };
    await act(async () => store().cloud.retry());
    await settle();
    server.reject = null;
    await act(async () => store().cloud.retryParked(store().cloud.parked[0].command.id));
    await settle();
    expect(mutations()[1].command).toMatchObject({ mutation: { type: "addExpense", expense: { id: "expense-removed", description: "Still mine" } } });
  });
});

describe("another window of the same account", () => {
  it("leaves the first window's unsent cost alone, then sends it once", async () => {
    await queueOfflineExpense();
    const first = root;
    const second = createRoot(browser.root.ownerDocument.createElement("div"));
    browser.navigator.onLine = false;
    root = second;
    await render();
    expect(saved()?.outbox).toHaveLength(1);
    expect(store().cloud.pendingCount).toBe(1);
    browser.navigator.onLine = true;
    await act(async () => store().cloud.refresh());
    await settle();
    await act(async () => store().cloud.retry());
    await settle();
    expect(server.expenses.map((expense) => expense.id)).toEqual(["expense-offline"]);
    expect(saved()?.outbox).toEqual([]);
    await act(async () => second.unmount());
    root = first;
    expect(saved()?.outbox).toEqual([]);
  });
});

describe("undo", () => {
  it("removes a queued cost, and deletes one already saved", async () => {
    await queueOfflineExpense();
    await act(async () => store().undo!.run());
    await settle();
    expect(saved()?.outbox).toEqual([]);
    expect(store().state.expenses.some((item) => item.id === "expense-offline")).toBe(false);

    await act(async () => store().cloud.refresh());
    await settle();
    await addExpense("expense-sent");
    await act(async () => store().undo!.run());
    await settle();
    expect(mutations().map((request) => request.command!.mutation.type)).toEqual(["addExpense", "deleteExpense"]);
    expect(mutations()[1].command!.basedOnChangeId).toBe(mutations()[0].command!.id);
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

describe("asking only for what is new", () => {
  const reopen = async () => {
    await act(async () => root.unmount());
    root = createRoot(browser.root);
    server.requests = [];
    await render();
  };
  const paths = () => server.requests.map((request) => request.path);
  afterEach(() => { vi.useRealTimers(); });

  it("opens from the device when nothing changed", async () => {
    signIn(ALEX);
    await render();
    const shown = store().state;
    await reopen();
    expect(paths()).toEqual(["/api/state?since=5"]);
    expect(store().cloud).toMatchObject({ status: "synced", lastSavedAt: "2026-12-22T00:00:00.000Z", pendingCount: 0 });
    const { people, groups, expenses, settlements } = shown;
    expect(store().state).toMatchObject({ people, groups, expenses, settlements });
  });

  it("shows what someone else added since", async () => {
    signIn(ALEX);
    await render();
    server.expenses.push({ ...seedState().expenses[0], id: "expense-theirs" });
    server.revision += 1;
    await reopen();
    expect(paths()).toEqual(["/api/state?since=5"]);
    expect(store().state.expenses.map((expense) => expense.id)).toContain("expense-theirs");
  });

  it("asks from the new revision after saving a change", async () => {
    signIn(ALEX);
    await render();
    await addExpense();
    await reopen();
    expect(paths()).toEqual(["/api/state?since=6"]);
    expect(store().state.expenses.map((expense) => expense.id)).toContain("expense-offline");
  });

  it("reads everything when the device holds unsent changes", async () => {
    await queueOfflineExpense();
    await reopen();
    expect(paths()[0]).toBe("/api/state");
    expect(server.expenses).toHaveLength(1);
  });

  it.each([["ten minutes later", 10 * 60_000], ["when the clock was moved back", -60_000]])("reads everything %s", async (_when, shift) => {
    signIn(ALEX);
    await render();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + shift });
    await reopen();
    expect(paths()).toEqual(["/api/state"]);
  });

  it("reads everything when the person asks for the online copy", async () => {
    signIn(ALEX);
    await render();
    server.requests = [];
    await act(async () => store().cloud.refresh());
    await settle();
    expect(paths()).toEqual(["/api/state"]);
  });

  it("still locks the ledger when access was removed", async () => {
    signIn(ALEX);
    await render();
    server.reject = { status: 403, error: "This account no longer has access to FairShare." };
    await reopen();
    expect(browser.text()).not.toContain("LEDGER");
    expect(saved()).toBeUndefined();
  });

  it("sends a change made while the check was still under way", async () => {
    signIn(ALEX);
    await render();
    await act(async () => root.unmount());
    root = createRoot(browser.root);
    const answer = fetch;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => { if (path.includes("since")) await held; return answer(path, init); });
    await render();
    await addExpense();
    release();
    await settle();
    expect(server.expenses.map((expense) => expense.id)).toEqual(["expense-offline"]);
    expect(store().cloud).toMatchObject({ status: "synced", pendingCount: 0 });
  });
});

describe("opening without sign-in", () => {
  /** What the sign-in library reports when it could not be loaded. */
  const unreachable = (status = "error") => {
    auth.current = { status, isLoaded: status === "degraded", isSignedIn: status === "degraded" ? false : undefined, userId: undefined, getToken: () => new Promise(() => undefined) };
  };
  const openedOnce = async () => {
    signIn(ALEX);
    await render();
    server.requests = [];
  };

  it.each(["loading", "error", "degraded"])("opens the saved ledger offline, queues three costs, and sends each once (%s)", async (status) => {
    await openedOnce();
    browser.navigator.onLine = false;
    unreachable(status);
    await reopen();
    expect(browser.text()).toContain("LEDGER");
    expect(store().cloud.status).toBe("offline");
    for (const id of ["one", "two", "three"]) await addExpense(id);

    // Force-quit and open again, still offline.
    await reopen();
    expect(store().state.expenses.filter((expense) => ["one", "two", "three"].includes(expense.id))).toHaveLength(3);
    expect(server.requests).toEqual([]);

    // Signal returns before sign-in does: still nothing is sent.
    browser.navigator.onLine = true;
    await act(async () => store().cloud.retry());
    await settle();
    expect(server.requests).toEqual([]);

    const before = store();
    signIn(ALEX);
    await render();
    expect(server.expenses.map((expense) => expense.id)).toEqual(["one", "two", "three"]);
    expect(mutations().every((request) => request.accountId === ALEX)).toBe(true);
    expect(store().cloud.status).toBe("synced");
    // The same open pages carried on, so nothing being typed was lost.
    expect(store().dispatch).toBe(before.dispatch);
  });

  it("still shows a cost when the app closed before the saved view caught up", async () => {
    await openedOnce();
    browser.navigator.onLine = false;
    unreachable();
    await reopen();
    const before = structuredClone(saved()!);
    await addExpense();
    await act(async () => root.unmount());
    browser.database.rows.set(ALEX, { ...before, outbox: saved()!.outbox });
    await reopen();
    expect(store().state.expenses.filter((expense) => expense.id === "expense-offline")).toHaveLength(1);
    expect(store().cloud.pendingCount).toBe(1);
    // Opening again does not add it, or its activity, twice.
    await reopen();
    expect(store().state.expenses.filter((expense) => expense.id === "expense-offline")).toHaveLength(1);
    expect(store().state.financialActivity?.filter((event) => event.entityId === "expense-offline")).toHaveLength(1);
  });

  it("locks the ledger and keeps unsent changes when someone else signs in", async () => {
    await openedOnce();
    browser.navigator.onLine = false;
    unreachable();
    await reopen();
    await addExpense();
    browser.navigator.onLine = true;
    signIn(SAM);
    await render();
    expect(store().session.accountId).toBe(SAM);
    expect(mutations()).toEqual([]);
    expect(saved(ALEX)?.outbox).toHaveLength(1);
    expect(saved(ALEX)).not.toHaveProperty("state");

    // Offline again, only the newer account opens.
    browser.navigator.onLine = false;
    unreachable();
    await reopen();
    expect(store().session.accountId).toBe(SAM);
  });

  it("locks the saved ledger once sign-in confirms the session ended", async () => {
    await openedOnce();
    auth.current = { isLoaded: true, isSignedIn: false, userId: null };
    await reopen();
    expect(browser.text()).toContain("Sign-in form");
    expect(saved()).toBeUndefined();

    browser.navigator.onLine = false;
    unreachable();
    await reopen();
    expect(browser.text()).not.toContain("LEDGER");
  });

  it("opens nothing after a deliberate sign-out", async () => {
    await openedOnce();
    await act(async () => store().requestSignOut!());
    await settle();
    browser.navigator.onLine = false;
    unreachable();
    await reopen();
    expect(browser.text()).toContain("Can’t reach sign-in yet");
  });

  it("never opens a saved ledger over an invitation", async () => {
    await openedOnce();
    browser.navigator.onLine = false;
    unreachable();
    await reopen("/join");
    expect(browser.text()).not.toContain("LEDGER");
    expect(browser.text()).toContain("Can’t reach sign-in yet");
  });

  it("waits for sign-in on a slow connection before opening the saved ledger", async () => {
    await openedOnce();
    vi.useFakeTimers();
    try {
      unreachable("loading");
      await act(async () => root.unmount());
      root = createRoot(browser.root);
      await act(async () => { root.render(<MemoryRouter><AuthenticatedProduct /></MemoryRouter>); });
      await act(async () => { await vi.advanceTimersByTimeAsync(2_900); });
      expect(browser.text()).toContain("Opening FairShare…");
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(browser.text()).toContain("LEDGER");
      expect(server.requests).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("after the move to Clerk's live setup", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends what the same person queued before the move", async () => {
    await queueOfflineExpense();
    signInMoved();
    await reopen();
    expect(mutations().map((request) => [request.accountId, request.command?.mutation.type])).toEqual([[ALEX, "addExpense"]]);
    expect(saved()?.outbox).toHaveLength(0);
    expect(browser.database.rows.has("user_new")).toBe(false);
  });

  it("treats a missing token as not known yet, never as someone else", async () => {
    await queueOfflineExpense();
    signInMoved(null);
    await reopen();
    expect(browser.text()).toContain("Opening FairShare");
    expect(saved()?.session).toBeTruthy();
    expect(saved()?.outbox).toHaveLength(1);
    signInMoved();
    await render();
    expect(browser.text()).toContain("LEDGER");
    // A renewal that briefly has no token must not close the ledger.
    signInMoved(null);
    await render();
    expect(browser.text()).toContain("LEDGER");
  });
});
