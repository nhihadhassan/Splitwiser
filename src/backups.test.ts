import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedState } from "./seed";
import type { Expense, MutationCommand, WorkspaceEnvelopeV3 } from "./types";

const fake = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
const auth = vi.hoisted(() => ({ accountId: "account-owner" }));
vi.mock("@vercel/blob", () => fake.module);
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn(() => ({ users: { getUser: vi.fn(async () => ({ publicMetadata: {} })) } })) }));
vi.mock("../api/_lib/auth.js", () => ({ requireAccountId: async () => auth.accountId, clerkClient: () => ({ users: { getUser: async (id: string) => ({ publicMetadata: id === "account-sam" ? { splitwiserPersonId: "person-sam" } : {} }) } }) }));

const { applyMutationCommand } = await import("../api/_lib/workspace.js");
const { BACKUP_SLOTS, keepHourlyBackup } = await import("../api/_lib/backups.js");
const { default: endpoint } = await import("../api/backups.js");
// @ts-expect-error A plain script without type declarations.
const { restore } = await import("../scripts/restore-backup.mjs");

const START = Date.UTC(2027, 2, 1, 9, 0);
const HOUR = 3_600_000;
const envelope = () => fake.memory.envelope as WorkspaceEnvelopeV3;
const backups = () => [...fake.memory.files].filter(([path]) => path.startsWith("private/backups/hour-"));
const call = (query = "", method = "GET") => endpoint.fetch(new Request(`https://app.test/api/backups${query}`, { method }));
const ids = (ledger: WorkspaceEnvelopeV3) => ledger.state.expenses.map((item) => item.id);

function expense(id: string): Expense {
  return {
    id, description: id, amount: 1_000, category: "food", date: "2027-03-01", groupId: "group-coast", splitMethod: "equally",
    splits: [{ personId: "me", owes: 500, paid: 1_000 }, { personId: "person-sam", owes: 500, paid: 0 }], createdAt: 1, createdBy: "me",
  };
}
const save = (id: string, extra: Partial<MutationCommand> = {}) =>
  applyMutationCommand("account-owner", { id: `command-${id}`, baseRevision: envelope().revision, createdAt: 1, mutation: { type: "addExpense", expense: expense(id) }, ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  auth.accountId = "account-owner";
  fake.memory.files.clear();
  fake.memory.failBackups = false;
  fake.memory.writes = 0;
  fake.memory.etag = "etag-1";
  fake.memory.envelope = {
    version: 3, revision: 4, updatedAt: new Date(START - 5 * HOUR).toISOString(), ownerPersonId: "me",
    accountLinks: [
      { accountId: "account-owner", personId: "me", role: "owner", status: "active", linkedAt: 1 },
      { accountId: "account-sam", personId: "person-sam", role: "member", status: "active", linkedAt: 2 },
    ],
    appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  };
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("hourly backups", () => {
  it("keeps the ledger as it was, once for each hour with a change", async () => {
    const before = structuredClone(envelope());
    await save("nine");
    vi.setSystemTime(START + 20 * 60_000);
    await save("nine-twenty");
    expect(backups()).toHaveLength(1);
    expect(JSON.parse(backups()[0][1].body)).toEqual(before);

    vi.setSystemTime(START + HOUR);
    await save("ten");
    expect(backups()).toHaveLength(2);
    expect(ids(JSON.parse(backups()[1][1].body)).slice(-2)).toEqual(["nine", "nine-twenty"]);
  });

  it("never keeps more than fourteen days of hours", async () => {
    for (let hour = 0; hour < BACKUP_SLOTS + 5; hour += 1) {
      vi.setSystemTime(START + hour * HOUR);
      await keepHourlyBackup({ updatedAt: new Date(START + (hour - 1) * HOUR).toISOString() } as WorkspaceEnvelopeV3, "synthetic-test-token");
    }
    expect(backups()).toHaveLength(BACKUP_SLOTS);
    const oldest = Math.min(...backups().map(([, file]) => file.uploadedAt.getTime()));
    expect(oldest).toBe(START + 5 * HOUR);
  });

  it("makes one copy when several phones save in the same moment", async () => {
    await Promise.all(["a", "b", "c"].map((id) => save(id)));
    expect(backups()).toHaveLength(1);
    expect(ids(envelope())).toEqual(expect.arrayContaining(["a", "b", "c"]));
  });

  it("does not keep the phone waiting when storage hangs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers();
    vi.setSystemTime(START);
    const put = fake.module.put;
    let signal: AbortSignal | undefined;
    vi.spyOn(fake.module, "put").mockImplementation((path, body, options) => {
      if (!path.startsWith("private/backups/")) return put(path, body, options);
      signal = (options as { abortSignal?: AbortSignal }).abortSignal;
      return new Promise(() => undefined);
    });
    const saving = keepHourlyBackup(envelope(), "synthetic-test-token");
    await vi.advanceTimersByTimeAsync(4_000);
    await saving;
    expect(signal?.aborted).toBe(true);
    expect(logged).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still saves the cost when the backup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fake.memory.failBackups = true;
    await save("kept");
    expect(ids(envelope())).toContain("kept");
  });
});

describe("downloading backups", () => {
  it("gives the owner the current ledger and earlier copies without sign-in links", async () => {
    await save("later");
    const { backups: listed } = await (await call()).json() as { backups: Array<{ slot: number; savedAt: string }> };
    expect(listed).toEqual([{ slot: Math.floor(START / HOUR) % BACKUP_SLOTS, savedAt: new Date(START).toISOString(), sizeBytes: expect.any(Number) }]);
    const now = await (await call("?copy=now")).json() as WorkspaceEnvelopeV3;
    const earlier = await (await call(`?copy=${listed[0].slot}`)).json() as WorkspaceEnvelopeV3;
    expect(ids(now)).toContain("later");
    expect(ids(earlier)).not.toContain("later");
    expect([now.accountLinks, earlier.accountLinks]).toEqual([[], []]);
  });

  it("refuses everyone else, and anything that is not a backup", async () => {
    await save("later");
    auth.accountId = "account-sam";
    for (const query of ["", "?copy=now", "?copy=0"]) expect((await call(query)).status).toBe(403);
    auth.accountId = "account-stranger";
    expect((await call("?copy=now")).status).toBe(403);
    auth.accountId = "account-owner";
    for (const query of ["?copy=", "?copy=../workspace-v3", "?copy=336", "?copy=999", "?copy=-1", "?copy=1e2"]) expect((await call(query)).status).toBe(400);
    expect((await call("?copy=1")).status).toBe(404);
    expect((await call("", "POST")).status).toBe(405);
  });
});

describe("restoring a backup", () => {
  const token = "synthetic-test-token";
  async function downloaded(query: string) {
    const file = join(await mkdtemp(join(tmpdir(), "fairshare-")), "backup.json");
    await writeFile(file, await (await call(query)).text());
    return file;
  }

  it("rehearses the whole path: back up, lose data, download, restore, carry on", async () => {
    const original = structuredClone(envelope().state);
    await save("unwanted");
    const input = await downloaded(`?copy=${Math.floor(START / HOUR) % BACKUP_SLOTS}`);
    // Access removed after the copy was made must stay removed.
    envelope().accountLinks[1].status = "disabled";
    const damaged = structuredClone(envelope());

    const dryRun = await restore({ input, token });
    expect(dryRun).toMatchObject({ mode: "dry-run", now: { expenses: 10 }, afterRestore: { expenses: 9 } });
    expect(envelope()).toEqual(damaged);

    const result = await restore({ input, token, write: true });
    expect(envelope().state.expenses).toEqual(original.expenses);
    expect(envelope().state.settlements).toEqual(original.settlements);
    expect(envelope().revision).toBe(damaged.revision + 1);
    expect(envelope().accountLinks).toEqual(damaged.accountLinks);
    expect(JSON.parse(fake.memory.files.get(result.previousCopy!)!.body)).toEqual(damaged);

    await save("after");
    expect(ids(envelope())).toContain("after");
    await expect(applyMutationCommand("account-sam", { id: "command-sam-1", baseRevision: 0, createdAt: 1, mutation: { type: "addExpense", expense: expense("sam") } })).rejects.toThrow("no longer has access");
  });

  it("restores straight from storage when the ledger itself is damaged", async () => {
    await save("later");
    const [path] = backups()[0];
    const { revision } = envelope();
    fake.memory.envelope = { version: 3 } as WorkspaceEnvelopeV3;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await restore({ from: path, token, write: true });
    expect(envelope().revision).toBeGreaterThan(revision + 1_000);
    expect(envelope().accountLinks).toHaveLength(2);
    await save("after");
    expect(ids(envelope())).toContain("after");
  });

  it("keeps the sign-in links when only the rest of the ledger is damaged", async () => {
    await save("later");
    const input = await downloaded("?copy=now");
    envelope().accountLinks[1].status = "disabled";
    const links = structuredClone(envelope().accountLinks);
    envelope().state.expenses[0].amount += 1;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await restore({ input, token, write: true });
    expect(envelope().accountLinks).toEqual(links);
  });

  it("refuses to leave everyone without a sign-in link", async () => {
    const input = await downloaded("?copy=now");
    fake.memory.envelope = { version: 3 } as WorkspaceEnvelopeV3;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(restore({ input, token, write: true })).rejects.toThrow("Use --from");
    expect(fake.memory.files.size).toBe(0);
  });

  it("stops when someone saves in the meantime, and refuses a file that is not a backup", async () => {
    await save("later");
    const input = await downloaded("?copy=now");
    const put = fake.module.put;
    const race = vi.spyOn(fake.module, "put").mockImplementation(async (path, body, options) => {
      if (path.includes("before-restore")) fake.memory.etag = "etag-someone-else";
      return put(path, body, options);
    });
    await expect(restore({ input, token, write: true })).rejects.toThrow();
    race.mockRestore();
    expect(ids(envelope())).toContain("later");
    await writeFile(input, JSON.stringify({ hello: "world" }));
    await expect(restore({ input, token, write: true })).rejects.toThrow("not a FairShare backup");
  });
});
