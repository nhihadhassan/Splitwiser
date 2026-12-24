/* The real server functions, counting how often they open the stored ledger. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedState } from "./seed";
import type { AuthorizedSnapshot, FinancialMutation, WorkspaceEnvelopeV3 } from "./types";

const blob = await vi.hoisted(async () => (await import("./testing/blobFake")).createLedgerFake());
const redis = await vi.hoisted(async () => (await import("./testing/redisFake")).createRedisFake());
const users = vi.hoisted(() => ({ invitedAs: "" }));
vi.mock("@vercel/blob", () => blob.module);
vi.mock("@upstash/redis", () => redis.module);
vi.mock("../api/_lib/auth.js", () => ({
  requireAccountId: async (request: Request) => request.headers.get("x-account"),
  clerkClient: () => ({ users: { getUser: async () => ({ publicMetadata: { splitwiserPersonId: users.invitedAs } }) } }),
}));

const stateApi = (await import("../api/state.js")).default;
const socialApi = (await import("../api/social.js")).default;
const mutationsApi = (await import("../api/mutations.js")).default;
const { spendWrites } = await import("../api/_lib/freshness.js");

const OWNER = "account-owner";
const SAM = "account-sam";
const MINUTE = 60_000;
const START = Date.parse("2027-01-06T12:00:00.000Z");

const call = (api: { fetch: (request: Request) => Promise<Response> }, account: string, path: string, body?: unknown) =>
  api.fetch(new Request(`https://app.example.test${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-account": account, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }));
const open = async (account: string, since?: number) => {
  const response = await call(stateApi, account, `/api/state${since === undefined ? "" : `?since=${since}`}`);
  return { status: response.status, body: await response.json() as AuthorizedSnapshot & { unchanged?: true } };
};
const reads = async (work: () => Promise<unknown>) => {
  const before = blob.memory.reads;
  await work();
  return blob.memory.reads - before;
};
let changes = 0;
const save = (account: string, mutation: FinancialMutation, extra = {}) =>
  call(mutationsApi, account, "/api/mutations", { id: `change-${changes += 1}-example`, baseRevision: blob.memory.envelope!.revision, createdAt: Date.now(), mutation, ...extra });
const newPerson = (id = `person-new-${changes}`): FinancialMutation => ({ type: "addPerson", person: { id, name: "New", color: "#123456" } });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN = "synthetic-test-token";
  process.env.SPLITWISER_UPSTASH_REDIS_REST_URL = "https://synthetic-redis.example.test";
  process.env.SPLITWISER_UPSTASH_REDIS_REST_TOKEN = "synthetic-test-token";
  redis.memory.values.clear();
  redis.memory.trouble = null;
  redis.memory.before = null;
  blob.memory.files.clear();
  blob.memory.envelope = {
    version: 3, revision: 7, updatedAt: new Date(START).toISOString(), ownerPersonId: "me",
    accountLinks: [
      { accountId: OWNER, personId: "me", role: "owner", status: "active", linkedAt: 1 },
      { accountId: SAM, personId: "person-sam", role: "member", status: "active", linkedAt: 1 },
    ],
    appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  } satisfies WorkspaceEnvelopeV3;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.SPLITWISER_DIRECT_READS;
  delete process.env.SPLITWISER_UPSTASH_REDIS_REST_URL;
  delete process.env.SPLITWISER_UPSTASH_REDIS_REST_TOKEN;
});

describe("reopening the app", () => {
  it("costs no ledger reads within ten minutes when nothing changed", async () => {
    expect(await reads(() => open(SAM))).toBe(1);
    vi.setSystemTime(START + 10 * MINUTE);
    expect(await reads(async () => {
      expect((await open(SAM, 7)).body).toEqual({ unchanged: true });
      expect((await call(socialApi, SAM, "/api/social?summary=1")).status).toBe(200);
      expect((await call(socialApi, SAM, "/api/social?all=1")).status).toBe(200);
    })).toBe(0);
  });

  it("reads the ledger again once the check is too old", async () => {
    await open(SAM);
    vi.setSystemTime(START + 11 * MINUTE);
    expect((await open(SAM, 7)).body.revision).toBe(7);
  });

  it("costs an open chat no ledger reads, however often it asks", async () => {
    await open(SAM);
    expect(await reads(async () => {
      for (let turn = 0; turn < 20; turn += 1) {
        await call(socialApi, SAM, "/api/social?groupId=group-coast&after=0");
        await call(socialApi, SAM, "/api/social", { action: "read", groupId: "group-coast", cursor: turn });
      }
    })).toBe(0);
  });

  it("sends the new ledger as soon as someone else saves", async () => {
    await open(SAM);
    expect((await save(OWNER, newPerson("person-late"))).status).toBe(200);
    const { body } = await open(SAM, 7);
    expect(body.revision).toBe(8);
    // Whoever saved already has the result.
    expect((await open(OWNER, 8)).body).toEqual({ unchanged: true });
  });

  it("notices an account being linked, which is a save too", async () => {
    await open(OWNER);
    users.invitedAs = "person-jules";
    expect((await open("account-jules")).status).toBe(200);
    expect((await open(OWNER, 7)).body.revision).toBe(8);
  });

  it("tells a stranger who guesses the revision nothing", async () => {
    await open(OWNER);
    users.invitedAs = "";
    expect((await open("account-stranger", 7)).status).toBe(403);
  });

  it("keeps each account to its own groups", async () => {
    await open(OWNER);
    await open(SAM);
    expect((await call(socialApi, OWNER, "/api/social?groupId=group-city")).status).toBe(200);
    expect((await call(socialApi, SAM, "/api/social?groupId=group-city")).status).toBe(403);
    expect((await call(socialApi, SAM, "/api/social", { action: "read", groupId: "group-city", cursor: 1 })).status).toBe(403);
    const { unreadByGroup } = await (await call(socialApi, SAM, "/api/social?summary=1")).json() as { unreadByGroup: Record<string, number> };
    expect(Object.keys(unreadByGroup)).not.toContain("group-city");
  });
});

describe("losing access", () => {
  it("shuts a removed member out of the group on their next request", async () => {
    const group = { ...blob.memory.envelope!.state.groups.find((item) => item.id === "group-coast")! };
    // Members with history cannot be removed, so start from a group without any.
    blob.memory.envelope!.state.expenses = blob.memory.envelope!.state.expenses.filter((item) => item.groupId !== group.id);
    blob.memory.envelope!.state.settlements = blob.memory.envelope!.state.settlements.filter((item) => item.groupId !== group.id);
    await open(SAM);
    expect((await call(socialApi, SAM, "/api/social?groupId=group-coast")).status).toBe(200);
    const removed = await save(OWNER, { type: "updateGroup", group: { ...group, memberIds: group.memberIds.filter((id) => id !== "person-sam") } }, { basedOnChangeId: group.lastChangeId ?? "none" });
    expect(await removed.json()).toMatchObject({ revision: 8 });
    expect((await call(socialApi, SAM, "/api/social?groupId=group-coast")).status).toBe(403);
    const { body } = await open(SAM, 7);
    expect(body.state.groups.map((item) => item.id)).not.toContain("group-coast");
  });
});

describe("when Redis has trouble", () => {
  it.each(["failing", "hanging"] as const)("saves and opens the ledger while Redis is %s", async (trouble) => {
    redis.memory.trouble = trouble;
    expect((await save(OWNER, newPerson("person-saved"))).status).toBe(200);
    expect((await open(SAM, 7)).body.revision).toBe(8);
    expect(blob.memory.envelope!.state.people.map((person) => person.id)).toContain("person-saved");
  }, 15_000);

  it.each(["zcount", "zadd", "expire", "set"])("loses nothing when Redis goes off at %s, halfway through a save", async (moment) => {
    await open(SAM);
    redis.memory.before = (command) => { if (command === moment) redis.memory.trouble = "failing"; };
    expect((await save(OWNER, newPerson("person-saved"))).status).toBe(200);
    redis.memory.before = null;
    redis.memory.trouble = null;
    // At worst the other phone hears about it late, never not at all.
    vi.setSystemTime(START + 11 * MINUTE);
    expect((await open(SAM, 7)).body.state.people.length).toBeGreaterThan(0);
    expect((await open(OWNER, 7)).body.state.people.map((person) => person.id)).toContain("person-saved");
  });

  it("never claims nothing changed when the server stops right after saving", async () => {
    await open(SAM);
    const put = vi.spyOn(blob.module, "put").mockImplementationOnce(async (_path, body) => {
      blob.memory.envelope = JSON.parse(body) as WorkspaceEnvelopeV3;
      throw new Error("The server stopped.");
    });
    expect((await save(OWNER, newPerson())).status).toBe(500);
    put.mockRestore();
    expect((await open(SAM, 7)).body.revision).toBe(8);
  });

  it("is not fooled by a slow reader that finishes after a save", async () => {
    await open(SAM);
    const old = structuredClone(blob.memory.envelope);
    await save(OWNER, newPerson());
    vi.spyOn(blob.module, "get").mockResolvedValueOnce({ statusCode: 200, stream: new Blob([JSON.stringify(old)]).stream(), blob: { etag: "old" } } as never);
    expect((await open(SAM)).body.revision).toBe(7);
    expect((await open(SAM, 7)).body.revision).toBe(8);
  });

  it("reads the ledger every time when the undo setting is on", async () => {
    process.env.SPLITWISER_DIRECT_READS = "1";
    await open(SAM);
    expect((await open(SAM, 7)).body.revision).toBe(7);
  });
});

describe("the monthly write allowance", () => {
  it("gives up backups, then photos, then saving", async () => {
    await spendWrites("ledger", 1_400);
    expect(await spendWrites("backup")).toBe(false);
    expect(await spendWrites("photo", 2)).toBe(true);
    await spendWrites("ledger", 298);
    expect(await spendWrites("photo", 2)).toBe(false);
    expect(await spendWrites("ledger", 200)).toBe(true);

    const refused = await save(OWNER, newPerson());
    // Not one of the answers a phone treats as "this change is wrong", so it stays queued.
    expect(refused.status).toBe(503);
    expect(blob.memory.envelope!.revision).toBe(7);
  });

  it("frees up again as writes pass thirty days", async () => {
    await spendWrites("ledger", 1_900);
    expect(await spendWrites("ledger")).toBe(false);
    vi.setSystemTime(START + 30 * 24 * 60 * MINUTE + 1);
    expect(await spendWrites("ledger")).toBe(true);
  });
});

describe("a minimum version", () => {
  const saveFrom = (build?: string) => mutationsApi.fetch(new Request("https://app.example.test/api/mutations", {
    method: "POST",
    headers: { "x-account": OWNER, "content-type": "application/json", ...(build && { "X-FairShare-Build": build }) },
    body: JSON.stringify({ id: `change-version-${build}`, baseRevision: 7, createdAt: Date.now(), mutation: newPerson(`person-${build}`) }),
  }));
  afterEach(() => { delete process.env.SPLITWISER_MIN_BUILD; });

  it("stops older versions from saving, and tells phones on every check", async () => {
    process.env.SPLITWISER_MIN_BUILD = "202701020900";
    expect((await saveFrom()).status).toBe(426);
    expect((await saveFrom("202701020859")).status).toBe(426);
    expect(blob.memory.envelope!.revision).toBe(7);
    expect((await saveFrom("202701020900")).status).toBe(200);
    const full = await call(stateApi, SAM, "/api/state");
    const quick = await call(stateApi, SAM, "/api/state?since=8");
    expect(full.headers.get("X-FairShare-Minimum")).toBe("202701020900");
    expect(await quick.json()).toEqual({ unchanged: true });
    expect(quick.headers.get("X-FairShare-Minimum")).toBe("202701020900");
  });

  it.each([undefined, "", "soon", "-1"])("accepts every version when the setting is %s", async (setting) => {
    if (setting !== undefined) process.env.SPLITWISER_MIN_BUILD = setting;
    expect((await saveFrom()).status).toBe(200);
    expect((await call(stateApi, SAM, "/api/state")).headers.has("X-FairShare-Minimum")).toBe(false);
  });
});
