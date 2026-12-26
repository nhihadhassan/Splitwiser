import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinancialMutation, WorkspaceEnvelopeV3 } from "./types";
import { seedState } from "./seed";

const store = vi.hoisted(() => ({ hashes: new Map<string, Map<string, unknown>>(), values: new Map<string, unknown>(), late: [] as Promise<unknown>[], account: "account-owner", revoked: [] as string[] }));
vi.mock("@vercel/functions", () => ({ waitUntil: (work: Promise<unknown>) => { store.late.push(work); } }));
vi.mock("web-push", () => ({ sendNotification: vi.fn(async () => ({})) }));
vi.mock("../api/_lib/redis.js", () => ({ connectRedis: () => ({
  get: async (key: string) => store.values.get(key) ?? null,
  set: async (key: string, value: unknown, options?: { nx?: boolean }) => options?.nx && store.values.has(key) ? null : (store.values.set(key, value), "OK"),
  del: async (key: string) => { store.values.delete(key); store.hashes.delete(key); return 1; },
  hkeys: async (key: string) => [...store.hashes.get(key)?.keys() ?? []],
  hgetall: async (key: string) => store.hashes.has(key) ? Object.fromEntries(store.hashes.get(key)!) : null,
  hdel: async (key: string, field: string) => Number(store.hashes.get(key)?.delete(field) ?? false),
  hset: async (key: string, fields: Record<string, unknown>) => { const hash = store.hashes.get(key) ?? store.hashes.set(key, new Map()).get(key)!; Object.entries(fields).forEach(([field, value]) => hash.set(field, value)); return 1; },
}) }));
vi.mock("../api/_lib/auth.js", () => ({ requireAccountId: async () => store.account, signOutEverywhere: async (id: string, keep?: string) => { store.revoked.push(`${id} keep ${keep ?? "none"}`); } }));
vi.mock("../api/_lib/access.js", () => ({ readerAccess: async () => ({}) }));

const envelope: WorkspaceEnvelopeV3 = {
  version: 3, revision: 1, updatedAt: "", ownerPersonId: "me", appliedMutationIds: [], receiptUsageBytes: 0, state: seedState(),
  accountLinks: [["account-owner", "me", "owner"], ["account-sam", "person-sam", "member"], ["account-jules", "person-jules", "member"]].map(([accountId, personId, role]) => ({ accountId, personId, role: role as "owner" | "member", status: "active" as const, linkedAt: 1 })),
};
vi.mock("../api/_lib/workspace.js", async () => {
  const { sessionFor } = await import("../api/_lib/authorization.js");
  return { resolveWorkspaceSession: async () => ({ envelope, session: sessionFor(envelope, store.account) }) };
});

const webpush = await import("web-push");
const real = await vi.importActual<typeof import("web-push")>("web-push");
const { default: push } = await import("../api/push.js");
const { default: session } = await import("../api/session.js");
const { noticeFor, noticeForMessage } = await import("../api/_lib/notices.js");
const { notifyLater } = await import("../api/_lib/push.js");

const phone = (name: string, host = "fcm.googleapis.com") => ({ endpoint: `https://${host}/fcm/send/${name}`, keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") } });
const post = (api: { fetch(request: Request): Promise<Response> }, path: string, body: unknown, method = "POST") => api.fetch(new Request(`https://example.test/api/${path}`, { method, body: JSON.stringify(body) }));
const signIn = (account: string, name: string) => { store.account = account; return post(push, "push", phone(name)); };
const dinner = (description = "Dinner 240,50") => ({ type: "addExpense", expense: { id: "e1", description, amount: 24_050, category: "food", date: "2030-06-01", groupId: "group-coast", splitMethod: "equally", createdAt: 1, splits: [{ personId: "me", owes: 12_025, paid: 24_050 }, { personId: "person-sam", owes: 12_025, paid: 0 }] } }) as FinancialMutation;
const tell = async (mutation: FinancialMutation, once: string) => { notifyLater(envelope, noticeFor(envelope.state, mutation, "me"), once); await Promise.all(store.late); };
const sent = () => vi.mocked(webpush.sendNotification).mock.calls.map(([device, payload]) => ({ to: device.endpoint.split("/").pop(), ...JSON.parse(String(payload)) as { title: string; body: string; url: string } }));

beforeEach(() => {
  store.hashes.clear(); store.values.clear(); store.late.length = 0; store.revoked.length = 0; store.account = "account-owner";
  vi.mocked(webpush.sendNotification).mockReset().mockResolvedValue({} as never);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.env.VAPID_PUBLIC_KEY = "public-key"; process.env.VAPID_PRIVATE_KEY = "private-key";
});

describe("what a notification says", () => {
  it("never says how much, whatever people typed", () => {
    for (const typed of ["Dinner 240,50", "R$ 1.200 boat", "$99", "Taxi 45.10 airport", "€12 café"]) expect(noticeFor(envelope.state, dinner(typed), "me")!.body).not.toMatch(/\d|[$€]/);
    expect(noticeFor(envelope.state, dinner(), "me")!.body).toMatch(/added Dinner\.$/);
  });

  it("does not repeat a chat message", () => {
    const notice = noticeForMessage(envelope.state, { id: "m", groupId: "group-coast", scope: "group", scopeId: "group-coast", authorPersonId: "me", body: "you owe me 50", createdAt: 1, reactions: [] })!;
    expect(JSON.stringify(notice)).not.toContain("50");
    expect(notice.to).not.toContain("me");
  });

  it("stays quiet about edits, votes and picks", () => {
    expect(noticeFor(envelope.state, { type: "pickItems", expenseId: "e1", picks: [] }, "me")).toBeNull();
    expect(noticeFor(envelope.state, { ...dinner(), type: "updateExpense" } as FinancialMutation, "me")).toBeNull();
  });
});

describe("who gets it", () => {
  it("reaches the people who share the cost, once, and nobody else", async () => {
    await signIn("account-owner", "mine"); await signIn("account-sam", "sams"); await signIn("account-jules", "juless");
    await tell(dinner(), "command-1"); await tell(dinner(), "command-1");
    expect(sent().map((item) => item.to)).toEqual(["sams"]);
  });

  it("follows whoever signed in on the phone last", async () => {
    await signIn("account-sam", "shared"); await signIn("account-jules", "shared");
    await tell(dinner(), "command-2");
    expect(sent()).toEqual([]);
  });

  it("forgets a phone that is gone, and a failure never reaches the save", async () => {
    await signIn("account-sam", "gone");
    vi.mocked(webpush.sendNotification).mockRejectedValueOnce({ statusCode: 410 });
    await tell(dinner(), "command-3"); await tell(dinner(), "command-4");
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("sends nothing and offers nothing without keys", async () => {
    await signIn("account-sam", "sams");
    delete process.env.VAPID_PRIVATE_KEY;
    await tell(dinner(), "command-5");
    expect(sent()).toEqual([]);
    expect((await push.fetch(new Request("https://example.test/api/push"))).status).toBe(503);
  });

  it("only ever contacts the real delivery services", async () => {
    for (const host of ["evil.example", "fcm.googleapis.com.evil.example", "fcm.googleapis.com:8443", "a@evil.example", "127.0.0.1", "web.push.apple.com@evil.example"]) expect((await post(push, "push", phone("x", host))).status).toBe(400);
    expect((await post(push, "push", { ...phone("x"), endpoint: "http://fcm.googleapis.com/x" })).status).toBe(400);
    expect((await post(push, "push", phone("x", "web.push.apple.com"))).status).toBe(201);
  });
});

it("leaves encrypted, signed with our keys, through the real library", async () => {
  const { createECDH } = await import("node:crypto");
  const curve = createECDH("prime256v1");
  const p256dh = curve.generateKeys("base64url");
  const request = real.generateRequestDetails({ ...phone("x"), keys: { ...phone("x").keys, p256dh } }, JSON.stringify({ body: "Sam added Dinner." }), { vapidDetails: { subject: "https://example.test", ...real.generateVAPIDKeys() }, TTL: 60, timeout: 1_000 });
  expect(typeof real.sendNotification).toBe("function");
  expect(request.headers.Authorization).toMatch(/^vapid t=/);
  expect(Buffer.from(request.body as unknown as Uint8Array).toString("latin1")).not.toContain("Dinner");
});

describe("a lost phone", () => {
  it("lets the owner sign a friend out, and stops notices there", async () => {
    await signIn("account-sam", "sams");
    store.account = "account-owner";
    expect((await post(session, "session", { signOut: "person-sam", keep: "their-session" })).status).toBe(200);
    expect(store.revoked).toEqual(["account-sam keep none"]);
    await tell(dinner(), "command-6");
    expect(sent()).toEqual([]);
  });

  it("lets a friend sign out only their own phones", async () => {
    store.account = "account-sam";
    expect((await post(session, "session", { signOut: "me" })).status).toBe(403);
    expect((await post(session, "session", {})).status).toBe(403);
    expect((await post(session, "session", { signOut: "person-sam", keep: "here" })).status).toBe(200);
    expect(store.revoked).toEqual(["account-sam keep here"]);
  });
});
