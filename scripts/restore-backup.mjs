import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { get, put } from "@vercel/blob";
import { assertManifest, preservationManifest, validateState } from "./migrate-workspace-v3.mjs";

const WORKSPACE_PATH = "private/workspace-v3.json";
/** Used when the current ledger cannot be read, to stay ahead of every phone. */
const REVISION_GAP = 100_000;

/**
 * The backup's people, groups and costs under a newer revision. Sign-in links come
 * from the current ledger whenever they can be read, even if the rest of it is damaged,
 * so nobody whose access was removed gets it back.
 */
export function restoredEnvelope(backup, current, now = new Date()) {
  const people = new Set(backup.state.people.map((person) => person.id));
  const links = Array.isArray(current?.accountLinks) && current.accountLinks.length ? current.accountLinks : backup.accountLinks;
  if (!links.length) {
    throw new Error("Neither the current ledger nor this file has the sign-in links. Downloaded copies leave them out. Use --from with the copy in private storage instead.");
  }
  const accountLinks = links.filter((link) => people.has(link.personId));
  const linked = new Set(accountLinks.filter((link) => link.status === "active").map((link) => link.personId));
  return {
    ...backup,
    revision: Number.isInteger(current?.revision) ? Math.max(current.revision, backup.revision) + 1 : backup.revision + REVISION_GAP,
    updatedAt: now.toISOString(),
    accountLinks,
    state: { ...backup.state, people: backup.state.people.map((person) => ({ ...person, claimed: linked.has(person.id) })) },
  };
}

async function read(path, token) {
  const result = await get(path, { access: "private", token, useCache: false });
  if (!result || result.statusCode !== 200) return null;
  return { text: await new Response(result.stream).text(), etag: result.blob.etag.replace(/^W\//, "") };
}

function envelopeFrom(text) {
  const envelope = JSON.parse(text);
  if (envelope?.version !== 3 || !Number.isInteger(envelope.revision) || !Array.isArray(envelope.accountLinks) || !Array.isArray(envelope.appliedMutationIds)) {
    throw new Error("This is not a FairShare backup.");
  }
  validateState(envelope.state);
  return envelope;
}

export async function restore({ input, from, write = false, token }) {
  const backupText = input ? await readFile(input, "utf8") : (await read(from, token))?.text;
  if (!backupText) throw new Error("That backup was not found.");
  const backup = envelopeFrom(backupText);
  const stored = await read(WORKSPACE_PATH, token);
  let current = null;
  let currentCounts = null;
  try {
    current = stored && JSON.parse(stored.text);
    currentCounts = current && preservationManifest(envelopeFrom(stored.text).state).counts;
  } catch {
    console.warn("The current ledger is damaged, so it can't be compared with the backup.");
  }
  const next = restoredEnvelope(backup, current);
  const summary = {
    backupFrom: backup.updatedAt,
    now: currentCounts,
    afterRestore: preservationManifest(next.state).counts,
  };
  if (!write) return { mode: "dry-run", ...summary };

  let previousCopy = null;
  if (stored) {
    previousCopy = `private/backups/before-restore-${Date.now()}.json`;
    await put(previousCopy, stored.text, { access: "private", token, contentType: "application/json" });
  }
  await put(WORKSPACE_PATH, JSON.stringify(next), {
    access: "private",
    token,
    allowOverwrite: Boolean(stored),
    contentType: "application/json",
    cacheControlMaxAge: 60,
    // Stops if anyone saved while this was running.
    ...(stored && { ifMatch: stored.etag }),
  });
  const verified = await read(WORKSPACE_PATH, token);
  assertManifest(preservationManifest(JSON.parse(verified.text).state), preservationManifest(next.state));
  return { mode: "restored-and-verified", ...summary, revision: next.revision, previousCopy };
}

async function main() {
  const { values } = parseArgs({ options: { input: { type: "string" }, from: { type: "string" }, write: { type: "boolean" } } });
  if (Boolean(values.input) === Boolean(values.from)) {
    throw new Error("Usage: node scripts/restore-backup.mjs (--input <downloaded.json> | --from private/backups/hour-<slot>.json) [--write]");
  }
  const token = process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN?.trim() ?? process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new Error("A private Blob read/write token is required.");
  console.log(JSON.stringify(await restore({ ...values, token }), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
