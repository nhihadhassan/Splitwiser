import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createInvitation: vi.fn(),
  getInvitationList: vi.fn(),
  revokeInvitation: vi.fn(),
  requireAccountId: vi.fn(),
  resolveWorkspaceSession: vi.fn(),
}));

vi.mock("../api/_lib/auth.js", () => ({
  requireAccountId: mocks.requireAccountId,
  clerkClient: () => ({ invitations: {
    createInvitation: mocks.createInvitation,
    getInvitationList: mocks.getInvitationList,
    revokeInvitation: mocks.revokeInvitation,
  } }),
}));

vi.mock("../api/_lib/workspace.js", () => ({
  resolveWorkspaceSession: mocks.resolveWorkspaceSession,
}));

import handler from "../api/invitations.js";

describe("invitation entry route", () => {
  const previousVercelEnv = process.env.VERCEL_ENV;
  const previousAppUrl = process.env.SPLITWISER_APP_URL;

  beforeEach(() => {
    process.env.VERCEL_ENV = "production";
    process.env.SPLITWISER_APP_URL = "https://splitwiser-xi.vercel.app/";
    mocks.requireAccountId.mockResolvedValue("owner-account");
    mocks.resolveWorkspaceSession.mockResolvedValue({
      envelope: {
        ownerPersonId: "owner-person",
        accountLinks: [],
        state: { people: [{ id: "invitee", name: "Invitee", color: "#456", claimed: false }] },
      },
      session: { capabilities: { manageInvites: true } },
    });
    mocks.getInvitationList.mockResolvedValue({ data: [
      { id: "typo", emailAddress: "invitte@example.test", publicMetadata: { splitwiserPersonId: "invitee" } },
      { id: "other", emailAddress: "other@example.test", publicMetadata: { splitwiserPersonId: "someone-else" } },
    ] });
    mocks.createInvitation.mockResolvedValue({
      id: "invitation-safe",
      status: "pending",
      emailAddress: "invitee@example.test",
    });
  });

  afterEach(() => {
    process.env.VERCEL_ENV = previousVercelEnv;
    process.env.SPLITWISER_APP_URL = previousAppUrl;
    vi.clearAllMocks();
  });

  it("sends Clerk invitations to the clean generic join route", async () => {
    const response = await handler.fetch(new Request("https://deployment.example/api/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: " INVITEE@example.test ", personId: "invitee" }),
    }));

    expect(response.status).toBe(201);
    expect(mocks.createInvitation).toHaveBeenCalledWith({
      emailAddress: "invitee@example.test",
      expiresInDays: 7,
      notify: true,
      redirectUrl: "https://splitwiser-xi.vercel.app/join",
      publicMetadata: { splitwiserPersonId: "invitee" },
    });
  });

  const call = (method: string, body?: unknown) => handler.fetch(new Request("https://deployment.example/api/invitations", {
    method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  }));

  it("cancels only that person's earlier invitation before sending a new one", async () => {
    expect((await call("POST", { email: "invitee@example.test", personId: "invitee" })).status).toBe(201);
    expect(mocks.revokeInvitation.mock.calls).toEqual([["typo"]]);
    expect(mocks.revokeInvitation.mock.invocationCallOrder[0]).toBeLessThan(mocks.createInvitation.mock.invocationCallOrder[0]);
  });

  it("lists and cancels waiting invitations", async () => {
    const list = await (await call("GET")).json() as { invitations: unknown[] };
    expect(list.invitations[0]).toEqual({ id: "typo", emailAddress: "invitte@example.test", personId: "invitee" });
    expect((await call("DELETE", { id: "typo" })).status).toBe(200);
    expect(mocks.revokeInvitation).toHaveBeenCalledWith("typo");
    expect((await call("DELETE", { id: "unknown" })).status).toBe(404);
    expect(mocks.revokeInvitation).toHaveBeenCalledTimes(1);
  });

  it.each(["GET", "POST", "DELETE"])("refuses %s from anyone but the owner", async (method) => {
    mocks.resolveWorkspaceSession.mockResolvedValue({ envelope: {}, session: { capabilities: { manageInvites: false } } });
    expect((await call(method, method === "GET" ? undefined : { id: "typo" })).status).toBe(403);
    expect(mocks.revokeInvitation).not.toHaveBeenCalled();
    expect(mocks.getInvitationList).not.toHaveBeenCalled();
  });
});
