/* One phone running the real store against the real ledger functions. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfflineAccountRecord } from "./offline";
import { photoStep, type WaitingPhoto } from "./photos";
import { seedState } from "./seed";
import { installBrowser } from "./testing/browser";
import type { Expense, MutationCommand, WorkspaceEnvelopeV3 } from "./types";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn() } })) }));
const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("@clerk/react", () => ({
  ClerkProvider: ({ children }: { children: unknown }) => children,
  SignIn: () => "Sign-in form",
  UserButton: () => null,
  useAuth: () => auth.current,
  useClerk: () => ({ status: "ready" }),
}));
const probe = vi.hoisted(() => ({ store: null as unknown }));
vi.mock("./components/Layout", async () => {
  const { useStore } = await import("./store");
  return { Layout: () => { probe.store = useStore(); return "LEDGER"; } };
});
/** What happens to the photo itself on its way to storage. */
const network = vi.hoisted(() => ({ send: async (_path: string, _photo: Blob): Promise<void> => undefined }));
vi.mock("@vercel/blob/client", () => ({ put: (path: string, photo: Blob) => network.send(path, photo) }));

const { AuthenticatedProduct } = await import("./App");
const { applyMutationCommand, readWorkspace } = await import("../api/_lib/workspace.js");
const { authorizedSnapshot, sessionFor } = await import("../api/_lib/authorization.js");
const { errorResponse } = await import("../api/_lib/http.js");
type Store = ReturnType<typeof import("./store").useStore>;

const ALEX = "user_alex";
let browser: ReturnType<typeof installBrowser>;
let root: Root;
let permissions: number;
let refuseUpload: Response | null;

const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
const online = (id = "expense-a") => envelope().state.expenses.find((item) => item.id === id);
const store = () => probe.store as Store;
const kept = () => [...browser.database.photos.values()] as WaitingPhoto[];
const arrive = async (path: string, photo: Blob) => { fake.memory.files.set(path, { body: await photo.text(), uploadedAt: new Date() }); };

const settle = () => act(async () => { for (let turn = 0; turn < 60; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async () => {
  await act(async () => { root.render(<MemoryRouter><AuthenticatedProduct /></MemoryRouter>); });
  await settle();
};
const reopen = async () => {
  await act(async () => root.unmount());
  root = createRoot(browser.root);
  await render();
};
/** Lets the phone finish what it started. Fails if it never does. */
const finished = async () => {
  for (let turn = 0; turn < 20 && (kept().length || store().cloud.status !== "synced"); turn += 1) await settle();
  expect(kept()).toHaveLength(0);
  expect(store().cloud).toMatchObject({ status: "synced", pendingCount: 0 });
};
/** Reconnects the way a person does: by pressing Save now or Retry. */
const reconnect = async () => {
  browser.navigator.onLine = true;
  await act(async () => { await store().cloud.retry(); });
  await settle();
};

const cost = (): Expense => ({ ...seedState().expenses[0], id: "expense-a", description: "Tacos", createdBy: "me", receipt: undefined });
const photo = (id: string, replaces?: string) => ({
  replaces,
  bytes: new TextEncoder().encode(`picture ${id}`).buffer as ArrayBuffer,
  receipt: { id, storagePath: `private/receipts/${ALEX}/${id}`, fileName: "r.jpg", mimeType: "image/jpeg" as const, sizeBytes: 1, width: 10, height: 10, createdAt: 1, createdBy: "me" },
});
const add = async (withPhoto = photo("photo-0001")) => {
  await act(async () => store().saveExpense({ type: "addExpense", expense: cost() }, withPhoto));
  await settle();
};

beforeEach(async () => {
  browser = installBrowser();
  root = createRoot(browser.root);
  permissions = 0;
  refuseUpload = null;
  network.send = arrive;
  fake.memory.files.clear();
  fake.memory.etag = "etag-1";
  fake.memory.writes = 0;
  fake.memory.envelope = {
    version: 3, revision: 0, updatedAt: "2027-01-01T00:00:00.000Z", ownerPersonId: "me",
    accountLinks: [{ accountId: ALEX, personId: "me", role: "owner", status: "active", linkedAt: 1 }],
    appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  };
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
  auth.current = {
    isLoaded: true, isSignedIn: true, userId: ALEX, sessionId: "session",
    getToken: async () => `header.${btoa(JSON.stringify({ sub: ALEX }))}.signature`,
    signOut: async () => { auth.current = { ...auth.current, isSignedIn: false, userId: null, sessionId: null }; },
  };
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    if (!browser.navigator.onLine) throw new TypeError("offline");
    try {
      if (path === "/api/receipts/upload") {
        permissions += 1;
        if (refuseUpload) return refuseUpload.clone();
        const { payload } = JSON.parse(init.body as string) as { payload: { pathname: string } };
        return Response.json(fake.memory.files.has(payload.pathname) ? { stored: true } : { clientToken: "token" });
      }
      if (path === "/api/mutations") await applyMutationCommand(ALEX, JSON.parse(init.body as string) as MutationCommand);
      const current = (await readWorkspace()).envelope;
      return Response.json(authorizedSnapshot(current, sessionFor(current, ALEX)));
    } catch (error) {
      return errorResponse(error);
    }
  });
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("receipt photos taken without internet", () => {
  it("saves the cost at once, keeps the photo through a restart, and sends both after reconnecting", async () => {
    browser.navigator.onLine = false;
    await add();
    expect(store().state.expenses.some((expense) => expense.id === "expense-a")).toBe(true);
    expect(store().cloud.pendingCount).toBe(2);
    expect(kept()).toHaveLength(1);
    await reopen();
    expect(store().photos.waiting).toHaveLength(1);
    await reconnect();
    await finished();
    expect(online()?.receipt).toMatchObject({ id: "photo-0001", sizeBytes: "picture photo-0001".length });
  });

  it("counts a photo that arrived without a reply as sent", async () => {
    network.send = async (path, blob) => { await arrive(path, blob); throw new TypeError("connection lost"); };
    await add();
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0001");
  });

  it("sends it again after the connection drops partway, without holding up anything else", async () => {
    network.send = async () => { browser.navigator.onLine = false; throw new TypeError("connection lost"); };
    await add();
    expect(online()).toBeDefined();
    expect(online()?.receipt).toBeUndefined();
    expect(kept()).toHaveLength(1);
    browser.navigator.onLine = true;
    network.send = arrive;
    await reopen();
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0001");
    expect(envelope().state.expenses.filter((expense) => expense.id === "expense-a")).toHaveLength(1);
  });

  it("attaches it once when the app closed between arriving and being added", async () => {
    let closed: Promise<void> | undefined;
    network.send = async (path, blob) => { await arrive(path, blob); closed ??= Promise.resolve(root.unmount()); };
    await act(async () => store().saveExpense({ type: "addExpense", expense: cost() }, photo("photo-0001")));
    await settle();
    expect(online()?.receipt).toBeUndefined();
    root = createRoot(browser.root);
    await render();
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0001");
    expect(envelope().appliedMutationIds.filter((id) => id === "photo-photo-0001")).toHaveLength(1);
  });

  it("says why a photo was refused, while the cost stays saved", async () => {
    refuseUpload = Response.json({ error: "Photos are paused." }, { status: 503 });
    await add();
    expect(online()).toBeDefined();
    expect(store().cloud).toMatchObject({ status: "conflict", pendingCount: 1 });
    expect(store().photos.problems).toEqual({ "photo-0001": "Photos are paused." });
    expect(permissions).toBe(1);
    refuseUpload = null;
    await act(async () => store().photos.retry("photo-0001"));
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0001");
  });

  it("asks which photo to keep when someone else added one first", async () => {
    browser.navigator.onLine = false;
    await add();
    browser.navigator.onLine = true;
    // The cost arrives first; its photo is held back while Sam adds another.
    refuseUpload = Response.json({ error: "Photos are paused." }, { status: 503 });
    await reconnect();
    const theirs = { ...photo("photo-theirs").receipt, createdBy: "person-sam" };
    fake.memory.files.set(theirs.storagePath, { body: "theirs", uploadedAt: new Date() });
    online()!.receipt = theirs;
    envelope().revision += 1;
    refuseUpload = null;
    await reopen();
    for (let turn = 0; turn < 20 && !store().photos.problems["photo-0001"]; turn += 1) await settle();
    expect(store().photos.problems["photo-0001"]).toBe("Someone else added a photo to this cost.");
    expect(online()?.receipt?.id).toBe("photo-theirs");
    await act(async () => store().photos.retry("photo-0001"));
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0001");
  });

  it("removes the photo with an undone cost, and with a cost that is deleted", async () => {
    browser.navigator.onLine = false;
    await add();
    await act(async () => store().undo!.run());
    await settle();
    expect(kept()).toHaveLength(0);
    await add();
    await act(async () => store().dispatch({ type: "deleteExpense", expenseId: "expense-a" }));
    await reconnect();
    await finished();
    expect(online()).toBeUndefined();
    expect([...fake.memory.files.keys()].filter((path) => path.includes("receipts"))).toEqual([]);
  });

  it("sends only the latest of two photos, and replaces one already online", async () => {
    browser.navigator.onLine = false;
    await add();
    const edit = (next: ReturnType<typeof photo> | null, removedReceiptId?: string) => act(async () => store().saveExpense(
      { type: "updateExpense", expense: { ...store().state.expenses.find((expense) => expense.id === "expense-a")!, ...(removedReceiptId && { receipt: undefined }) }, removedReceiptId }, next));
    await edit(photo("photo-0002"));
    await reconnect();
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0002");
    expect([...fake.memory.files.keys()].filter((path) => path.includes("receipts"))).toHaveLength(1);
    await edit(photo("photo-0003", "photo-0002"));
    await finished();
    expect(online()?.receipt?.id).toBe("photo-0003");
    await edit(null, "photo-0003");
    await finished();
    expect(online()?.receipt).toBeUndefined();
  });

  it("warns before signing out with an unsent photo, then erases it", async () => {
    refuseUpload = Response.json({ error: "Photos are paused." }, { status: 503 });
    await add();
    expect((browser.database.rows.get(ALEX) as OfflineAccountRecord).outbox).toHaveLength(0);
    await act(async () => store().requestSignOut!());
    await settle();
    expect(browser.text()).toContain("Sign out and lose unsent changes?");
    await act(async () => browser.click("Delete and sign out"));
    await settle();
    expect(kept()).toHaveLength(0);
  });

  it("does not save the cost without its photo when the phone is full", async () => {
    const { open } = browser.database;
    vi.stubGlobal("indexedDB", { open: (name: string) => { if (name === "fairshare-photos") throw new Error("full"); return open(name); } });
    let problem = "";
    await act(async () => { await store().saveExpense({ type: "addExpense", expense: cost() }, photo("photo-0001")).catch((error: Error) => { problem = error.message; }); });
    expect(problem).toContain("no room for the photo");
    expect(store().state.expenses.some((expense) => expense.id === "expense-a")).toBe(false);
  });
});

describe("what to do with a photo", () => {
  const { receipt, bytes } = photo("photo-0001");
  const waiting: WaitingPhoto = { id: receipt.id, accountId: ALEX, expenseId: "expense-a", receipt, bytes };
  const state = { ...seedState(), expenses: [cost()] };
  const command = (mutation: MutationCommand["mutation"]) => ({ id: "c", baseRevision: 0, createdAt: 1, mutation });

  it("waits for its cost, and never drops one whose cost it cannot see", () => {
    expect(photoStep(waiting, state, [command({ type: "addExpense", expense: cost() })])).toBe("wait");
    expect(photoStep(waiting, state, [])).toBe("send");
    expect(photoStep(waiting, { ...state, expenses: [] }, [])).toBe("missing");
  });
  it("is done once attached or given up on", () => {
    expect(photoStep(waiting, { ...state, expenses: [{ ...cost(), receipt }] }, [])).toBe("done");
    expect(photoStep({ ...waiting, queued: true }, state, [])).toBe("done");
    expect(photoStep({ ...waiting, queued: true }, state, [command({ type: "attachReceipt", expenseId: "expense-a", receipt })])).toBe("wait");
  });
});
