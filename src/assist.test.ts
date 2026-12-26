import { beforeEach, describe, expect, it, vi } from "vitest";
import { placeFrom, receiptFrom } from "./assistResult";

const server = vi.hoisted(() => ({ counts: new Map<string, number>(), redis: true, member: true }));
vi.mock("../api/_lib/auth.js", () => ({ requireAccountId: async () => "account-secret-name" }));
vi.mock("../api/_lib/access.js", async () => {
  const { HttpError } = await import("../api/_lib/http.js");
  return { readerAccess: async () => { if (!server.member) throw new HttpError(403, "This account does not have an accepted invitation."); } };
});
vi.mock("../api/_lib/redis.js", () => ({ connectRedis: () => server.redis ? { incr: async (key: string) => { server.counts.set(key, (server.counts.get(key) ?? 0) + 1); return server.counts.get(key); }, expire: async () => 1 } : null }));
const { default: assist } = await import("../api/assist.js");

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");
const ask = (body: unknown = { question: "receipt", image: JPEG }) => assist.fetch(new Request("https://example.test/api/assist", { method: "POST", body: JSON.stringify(body) }));
const google = (answer: unknown, status = 200, finishReason = "STOP") => vi.fn(async () => Response.json({ candidates: [{ finishReason, content: { parts: [{ text: typeof answer === "string" ? answer : JSON.stringify(answer) }] } }] }, { status }));
const sent = () => vi.mocked(fetch).mock.calls[0] as [string, RequestInit];

const RECEIPT = { merchant: "Cantina do Teste", date: "2030-06-01", currency: "BRL", total: "1.110,00", items: [{ description: "Moqueca", amount: "R$ 950,00" }, { description: "Água", amount: "59,09" }], charges: [{ kind: "fee", label: "Serviço 10%", amount: "100,91" }] };

beforeEach(() => {
  Object.assign(server, { redis: true, member: true });
  server.counts.clear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.env.GEMINI_API_KEY = "synthetic-key";
  vi.stubGlobal("fetch", google(RECEIPT));
});

describe("reading with Google", () => {
  it("stays off without a key", async () => {
    delete process.env.GEMINI_API_KEY;
    expect((await ask()).status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the picture and nothing about the person, and keeps the key out of the address", async () => {
    const reply = await ask();
    expect(reply.status).toBe(200);
    const [address, init] = sent();
    expect(address).not.toContain("synthetic-key");
    expect(String(init.body)).not.toContain("account-secret-name");
    expect(JSON.stringify(await reply.json())).not.toContain("synthetic-key");
  });

  it.each([
    ["someone outside the ledger", () => { server.member = false; }, 403],
    ["a missing counter, so it can never run up a bill", () => { server.redis = false; }, 503],
  ])("refuses %s", async (_, change, status) => {
    change();
    expect((await ask()).status).toBe(status);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses anything that is not a picture, and unknown questions", async () => {
    for (const body of [null, {}, { question: "receipt" }, { question: "receipt", image: Buffer.from("<svg>").toString("base64") }, { question: "secrets", image: JPEG }]) expect((await ask(body)).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops after a day's worth", async () => {
    for (let index = 0; index < 40; index += 1) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
    expect(fetch).toHaveBeenCalledTimes(40);
  });

  it("passes on trouble without repeating Google's words", async () => {
    vi.stubGlobal("fetch", google("quota", 429));
    expect((await ask()).status).toBe(429);
    vi.stubGlobal("fetch", google("private words", 400));
    const refused = await ask();
    expect(refused.status).toBe(503);
    expect(await refused.text()).not.toContain("private words");
    vi.stubGlobal("fetch", google("{\"total\":", 200, "MAX_TOKENS"));
    expect((await ask()).status).toBe(422);
  });
});

describe("what the AI said", () => {
  it("becomes cents and a sum worked out by code", () => {
    expect(receiptFrom(RECEIPT)).toMatchObject({ merchant: "Cantina do Teste", totalCents: 111_000, sumCents: 111_000, date: "2030-06-01", currency: "BRL", lineItems: [{ cents: 95_000 }, { cents: 5_909 }], charges: [{ kind: "fee", cents: 10_091 }] });
  });

  it("shows when the lines do not add up", () => {
    const read = receiptFrom({ ...RECEIPT, total: "1.200,00" });
    expect(read.totalCents).not.toBe(read.sumCents);
  });

  it("survives nonsense", () => {
    for (const value of [null, "x", 5, [], { total: 12, items: "no", charges: [null, { kind: "bribe", amount: "5,00" }], date: "2030-13-45", merchant: {} }]) {
      expect(receiptFrom(value)).toMatchObject({ totalCents: null, sumCents: null, date: null, lineItems: [], charges: [] });
    }
    expect(receiptFrom({ total: "-5.00" }).totalCents).toBeNull();
    expect(receiptFrom({ total: "99999999999.00" }).totalCents).toBeNull();
    expect(receiptFrom({ total: "4.00", charges: [{ kind: "discount", amount: "1.00" }], items: [{ description: "Tea", amount: "5.00" }] }).sumCents).toBe(400);
  });

  it("names a place only when one is named", () => {
    expect(placeFrom({ name: "Mirante Teste", city: "Rio", country: "Brazil", category: "sightseeing" })).toEqual({ title: "Mirante Teste", address: "Rio, Brazil", category: "sightseeing" });
    expect(placeFrom({ name: " ", city: "Rio" })).toBeNull();
    expect(placeFrom({ name: "X", category: "crime" })).toEqual({ title: "X" });
  });
});
