// Read-only. Run after importing people into Clerk's live setup and before the
// site starts using it: checks that everyone keeps the ledger they have today.
//   OLD_CLERK_SECRET_KEY, NEW_CLERK_SECRET_KEY, SPLITWISER_BLOB_READ_WRITE_TOKEN
//   node scripts/check-account-move.mjs --owner-account <current SPLITWISER_OWNER_USER_ID>
import { pathToFileURL } from "node:url";
import { createClerkClient } from "@clerk/backend";
import { get } from "@vercel/blob";

const verifiedEmails = (user) => new Set((user.emailAddresses ?? [])
  .filter((item) => item.verification?.status === "verified")
  .map((item) => item.emailAddress.toLowerCase()));

/** Problems that would lock someone out or show them someone else's ledger. Empty means safe. */
export function checkMove({ envelope, ownerAccountId, oldUsers, newUsers }) {
  const problems = [];
  const nameOf = (personId) => envelope.state.people.find((person) => person.id === personId)?.name ?? personId;
  const active = envelope.accountLinks.filter((link) => link.status === "active");
  const ownerLink = active.find((link) => link.role === "owner");
  if (!ownerLink) problems.push("The ledger has no active owner account.");
  else if (ownerLink.accountId !== ownerAccountId) problems.push("The owner setting is not the account the ledger belongs to.");
  for (const link of active) {
    const name = nameOf(link.personId);
    const before = oldUsers.find((user) => user.id === link.accountId);
    const after = newUsers.filter((user) => user.externalId === link.accountId);
    if (!before) { problems.push(`${name}: the current account was not found.`); continue; }
    if (after.length !== 1) { problems.push(`${name}: expected one live account, found ${after.length}.`); continue; }
    if (after[0].banned || after[0].locked) problems.push(`${name}: the live account is blocked.`);
    const emails = verifiedEmails(after[0]);
    if (![...verifiedEmails(before)].some((email) => emails.has(email))) problems.push(`${name}: the live account has a different email address.`);
    const claims = after[0].publicMetadata?.splitwiserPersonId;
    if (claims !== undefined && claims !== link.personId) problems.push(`${name}: the live account is marked as someone else.`);
  }
  const known = new Set(oldUsers.map((user) => user.id));
  for (const user of newUsers) {
    if (user.externalId && !known.has(user.externalId)) problems.push(`Live account ${user.id} claims an earlier account that does not exist.`);
  }
  return { people: active.length, problems };
}

async function allUsers(secretKey) {
  const { users } = createClerkClient({ secretKey });
  const found = [];
  for (;;) {
    const { data } = await users.getUserList({ limit: 100, offset: found.length, orderBy: "+created_at" });
    found.push(...data);
    if (data.length < 100) return found;
  }
}

async function main() {
  const setting = (name) => process.env[name]?.trim() || (() => { throw new Error(`${name} is missing.`); })();
  const ownerAccountId = process.argv[process.argv.indexOf("--owner-account") + 1];
  if (!process.argv.includes("--owner-account") || !ownerAccountId) throw new Error("Add --owner-account with the current owner account ID.");
  const oldKey = setting("OLD_CLERK_SECRET_KEY");
  const newKey = setting("NEW_CLERK_SECRET_KEY");
  if (!oldKey.startsWith("sk_test_") || !newKey.startsWith("sk_live_")) throw new Error("The old key must be the test one and the new key the live one.");
  const [stored, oldUsers, newUsers] = await Promise.all([
    get("private/workspace-v3.json", { access: "private", token: setting("SPLITWISER_BLOB_READ_WRITE_TOKEN"), useCache: false }),
    allUsers(oldKey),
    allUsers(newKey),
  ]);
  if (stored?.statusCode !== 200) throw new Error("The ledger could not be read.");
  const { people, problems } = checkMove({ envelope: await new Response(stored.stream).json(), ownerAccountId, oldUsers, newUsers });
  for (const problem of problems) console.log(`- ${problem}`);
  console.log(problems.length ? `Do not switch yet: ${problems.length} to fix.` : `Safe to switch: all ${people} people keep their account.`);
  if (problems.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
