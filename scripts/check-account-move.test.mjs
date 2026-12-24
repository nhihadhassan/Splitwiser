import { describe, expect, it } from "vitest";
import { checkMove } from "./check-account-move.mjs";

const email = (address, status = "verified") => ({ emailAddress: address, verification: { status } });
const user = (id, address, more = {}) => ({ id, externalId: null, emailAddresses: [email(address)], publicMetadata: {}, ...more });

function sample() {
  return {
    ownerAccountId: "user_old1",
    envelope: {
      state: { people: [{ id: "me", name: "Alex" }, { id: "p2", name: "Sam" }] },
      accountLinks: [
        { accountId: "user_old1", personId: "me", role: "owner", status: "active" },
        { accountId: "user_old2", personId: "p2", role: "member", status: "active" },
        { accountId: "user_gone", personId: "p2", role: "member", status: "disabled" },
      ],
    },
    oldUsers: [user("user_old1", "alex@example.com"), user("user_old2", "sam@example.com", { publicMetadata: { splitwiserPersonId: "p2" } })],
    newUsers: [
      user("user_new1", "Alex@example.com", { externalId: "user_old1" }),
      user("user_new2", "sam@example.com", { externalId: "user_old2", publicMetadata: { splitwiserPersonId: "p2" } }),
    ],
  };
}
const problemsAfter = (change) => { const input = sample(); change(input); return checkMove(input).problems; };

describe("check before switching Clerk to live", () => {
  it("passes when everyone has exactly one matching live account", () => {
    expect(checkMove(sample())).toEqual({ people: 2, problems: [] });
  });

  it.each([
    ["someone was not imported", (input) => { input.newUsers.pop(); }],
    ["someone signed up again instead of being imported", (input) => { input.newUsers[1].externalId = null; }],
    ["two accounts were swapped", (input) => { input.newUsers[0].externalId = "user_old2"; input.newUsers[1].externalId = "user_old1"; }],
    ["an email is not confirmed", (input) => { input.newUsers[1].emailAddresses = [email("sam@example.com", "unverified")]; }],
    ["the live account is for another person", (input) => { input.newUsers[1].publicMetadata.splitwiserPersonId = "me"; }],
    ["the owner setting was changed to the new ID", (input) => { input.ownerAccountId = "user_new1"; }],
    ["a live account claims an unknown earlier one", (input) => { input.newUsers.push(user("user_new3", "x@example.com", { externalId: "user_nobody" })); }],
  ])("stops the switch when %s", (_name, change) => {
    expect(problemsAfter(change).length).toBeGreaterThan(0);
  });
});
