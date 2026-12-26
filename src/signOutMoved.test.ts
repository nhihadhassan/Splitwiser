import { afterEach, beforeEach, expect, it, vi } from "vitest";

type User = { id: string; externalId: string | null; publicMetadata: Record<string, unknown> };
const store = vi.hoisted(() => ({ users: [] as User[], sessions: {} as Record<string, string[]>, ended: [] as string[] }));
vi.mock("@clerk/backend", () => ({
  createClerkClient: ({ secretKey }: { secretKey: string }) => ({
    users: { getUserList: async ({ externalId }: { externalId?: string[] }) => ({ data: externalId ? store.users.filter((user) => user.externalId === externalId[0]) : store.users }) },
    sessions: {
      getSessionList: async ({ userId }: { userId: string }) => ({ data: (store.sessions[`${secretKey} ${userId}`] ?? []).filter((id) => !store.ended.includes(id)).map((id) => ({ id })) }),
      revokeSession: async (id: string) => { store.ended.push(id); },
    },
  }),
}));

beforeEach(() => {
  vi.stubEnv("CLERK_SECRET_KEY", "live");
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_live_x");
  vi.stubEnv("OLD_ADDRESS_CLERK_SECRET_KEY", "old");
  store.ended = [];
  store.sessions = { "live user_new": ["phone", "laptop"], "live user_other": ["stranger"], "old user_old": ["earlier"] };
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ["imported", { externalId: "user_old", publicMetadata: {} }],
  ["linked by hand", { externalId: null, publicMetadata: { earlierAccountId: "user_old" } }],
])("signs out someone who was %s, at both addresses", async (_how, link) => {
  store.users = [{ id: "user_other", externalId: null, publicMetadata: {} }, { id: "user_new", ...link }];
  const { signOutEverywhere } = await import("../api/_lib/auth.js");
  await signOutEverywhere("user_old", "laptop");
  expect(store.ended).toEqual(["phone", "earlier"]);
});

it("leaves everyone else signed in when nobody is linked", async () => {
  store.users = [{ id: "user_other", externalId: null, publicMetadata: {} }];
  const { signOutEverywhere } = await import("../api/_lib/auth.js");
  await signOutEverywhere("user_old");
  expect(store.ended).toEqual(["earlier"]);
});
