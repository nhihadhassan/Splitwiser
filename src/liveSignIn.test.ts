import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountIdFrom } from "./accountId";
import { OLD_SITE_URL, NEW_SITE_URL } from "./site";

// Real tokens signed by two stand-in Clerk setups, checked by the real Clerk library.
const TEST_KEY = `pk_test_${btoa("test.clerk.accounts.dev$")}`;
const LIVE_KEY = `pk_live_${btoa("clerk.fairshare.nhihadhassan.ca$")}`;
type Setup = { issuer: string; kid: string; pair: CryptoKeyPair };
const setups = {} as { test: Setup; live: Setup };
const encode = (value: string | ArrayBuffer) => btoa(typeof value === "string" ? value : String.fromCharCode(...new Uint8Array(value)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function token(setup: Setup, claims: Record<string, unknown>, origin = NEW_SITE_URL) {
  const now = Math.floor(Date.now() / 1000);
  const body = [{ alg: "RS256", typ: "JWT", kid: setup.kid }, { iss: setup.issuer, azp: origin, sid: "sess_1", iat: now - 5, nbf: now - 5, exp: now + 60, ...claims }]
    .map((part) => encode(JSON.stringify(part))).join(".");
  return `${body}.${encode(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", setup.pair.privateKey, new TextEncoder().encode(body)))}`;
}
async function account(jwt: string, origin = NEW_SITE_URL) {
  const { requireAccountId } = await import("../api/_lib/auth.js");
  const request = new Request(`${origin}/api/session`, { headers: { Authorization: `Bearer ${jwt}`, host: new URL(origin).host } });
  return requireAccountId(request).catch((error: { status: number }) => error.status);
}

beforeAll(async () => {
  for (const [name, issuer] of [["test", "https://test.clerk.accounts.dev"], ["live", "https://clerk.fairshare.nhihadhassan.ca"]] as const) {
    const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
    setups[name] = { issuer, kid: `kid_${name}`, pair };
  }
});
beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("SPLITWISER_CLERK_AUTHORIZED_PARTIES", `${NEW_SITE_URL},${OLD_SITE_URL}`);
  vi.stubEnv("CLERK_SECRET_KEY", "sk_live_new");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", LIVE_KEY);
  vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string> | Headers }) => {
    const setup = new Headers(init.headers).get("authorization") === "Bearer sk_live_new" ? setups.live : setups.test;
    return Response.json({ keys: [{ ...await crypto.subtle.exportKey("jwk", setup.pair.publicKey), kid: setup.kid, use: "sig", alg: "RS256" }] });
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("moving to Clerk's live setup", () => {
  it("keeps the earlier account ID for someone who was moved", async () => {
    expect(await account(await token(setups.live, { sub: "user_new", userId: "user_old" }))).toBe("user_old");
  });

  it("gives someone new their own ID", async () => {
    expect(await account(await token(setups.live, { sub: "user_new", userId: "user_new" }))).toBe("user_new");
  });

  it.each([[{}], [{ userId: "{{user.external_id || user.id}}" }], [{ userId: "../user_old" }], [{ userId: "" }]])(
    "lets nobody in while the live setup does not send a usable ID: %j", async (claims) => {
      expect(await account(await token(setups.live, { sub: "user_new", ...claims }))).toBe(503);
    });

  it("refuses earlier sign-ins at the new address", async () => {
    expect(await account(await token(setups.test, { sub: "user_old" }))).toBe(401);
  });

  it("refuses a changed token", async () => {
    const [head, , signature] = (await token(setups.live, { sub: "user_new", userId: "user_new" })).split(".");
    const [, body] = (await token(setups.live, { sub: "user_new", userId: "user_old" })).split(".");
    expect(await account(`${head}.${body}.${signature}`)).toBe(401);
  });

  it("keeps earlier sign-ins working at the old address only", async () => {
    vi.stubEnv("OLD_ADDRESS_CLERK_SECRET_KEY", "sk_test_old");
    vi.stubEnv("NEXT_PUBLIC_OLD_ADDRESS_CLERK_PUBLISHABLE_KEY", TEST_KEY);
    expect(await account(await token(setups.test, { sub: "user_old" }, OLD_SITE_URL), OLD_SITE_URL)).toBe("user_old");
    expect(await account(await token(setups.test, { sub: "user_old" }, OLD_SITE_URL))).toBe(401);
    expect(await account(await token(setups.test, { sub: "user_old", userId: "user_old" }))).toBe(401);
    expect(await account(await token(setups.test, { sub: "user_old" }), OLD_SITE_URL)).toBe(401);
    expect(await account(await token(setups.live, { sub: "user_new", userId: "user_old" }, OLD_SITE_URL), OLD_SITE_URL)).toBe(401);
    expect(await account(await token(setups.live, { sub: "user_new", userId: "user_old" }))).toBe("user_old");
  });

  it("changes nothing before the switch", async () => {
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test_old");
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", TEST_KEY);
    for (const origin of [NEW_SITE_URL, OLD_SITE_URL]) {
      expect(await account(await token(setups.test, { sub: "user_old" }, origin), origin)).toBe("user_old");
    }
    expect(accountIdFrom({ sub: "user_old" }, TEST_KEY)).toBe("user_old");
  });
});
