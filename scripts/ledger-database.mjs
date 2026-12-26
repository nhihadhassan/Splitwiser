import { readFile } from "node:fs/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import * as blob from "@vercel/blob";
import { preservationManifest, validateState } from "./migrate-workspace-v3.mjs";

const WORKSPACE_PATH = "private/workspace-v3.json";
const USAGE = `Usage: node scripts/ledger-database.mjs <prepare|copy|check|back> [--write] [--replace]

  prepare  Make the tables.
  copy     Copy the ledger file into the database. --replace if the database already holds one.
  check    Compare the file and the database. Changes nothing.
  back     Copy the database's ledger into the file again.

prepare, copy and back only say what they would do until --write is added.`;

async function readFileLedger(store, token) {
  const result = await store.get(WORKSPACE_PATH, { access: "private", token, useCache: false });
  if (!result || result.statusCode !== 200) return null;
  const envelope = JSON.parse(await new Response(result.stream).text());
  if (envelope?.version !== 3 || !Number.isInteger(envelope.revision)) throw new Error("The ledger file is not a FairShare ledger.");
  validateState(envelope.state);
  return { envelope, etag: result.blob.etag.replace(/^W\//, "") };
}

async function readDatabaseLedger(query) {
  const { rows } = await query("select envelope from fairshare.ledger");
  if (!rows.length) return null;
  validateState(rows[0].envelope.state);
  return rows[0].envelope;
}

const summary = (envelope) => envelope && { revision: envelope.revision, ...preservationManifest(envelope.state).counts };

export async function run(command, { query, store = blob, token, write = false, replace = false }) {
  if (command === "prepare") {
    const sql = await readFile(new URL("../db/ledger.sql", import.meta.url), "utf8");
    if (write) await query(sql);
    return { done: write };
  }
  const file = await readFileLedger(store, token);
  const database = await readDatabaseLedger(query);
  const report = { file: summary(file?.envelope), database: summary(database), same: Boolean(file) && isDeepStrictEqual(file.envelope, database) };
  if (command === "check") return report;
  if (command === "copy") {
    if (!file) throw new Error("The ledger file was not found.");
    if (report.same) return { ...report, done: false };
    if (database && !replace) throw new Error("The database already holds a ledger. Add --replace to put the file's ledger over it.");
    if (database && database.revision >= file.envelope.revision) throw new Error("The database's ledger is as new as the file, or newer. Nothing was copied.");
    if (!write) return { ...report, done: false };
    const { envelope } = file;
    const { rows } = await query(
      `with saved as (
         insert into fairshare.ledger (revision, envelope) values ($1, $2)
         on conflict (only_row) do update set revision = excluded.revision, envelope = excluded.envelope where fairshare.ledger.revision = $3
         returning revision
       )
       insert into fairshare.changes (revision, kind, saved_at, detail) select revision, 'start', $4, $2 from saved returning revision`,
      [envelope.revision, JSON.stringify(envelope), database?.revision ?? -1, Date.now()],
    );
    if (!rows.length) throw new Error("The database changed while copying. Nothing was copied.");
  } else if (command === "back") {
    if (!database) throw new Error("The database holds no ledger.");
    if (report.same) return { ...report, done: false };
    if (file && file.envelope.revision >= database.revision) throw new Error("The file is as new as the database, or newer. Nothing was copied.");
    if (!write) return { ...report, done: false };
    await store.put(WORKSPACE_PATH, JSON.stringify(database), { access: "private", token, contentType: "application/json", cacheControlMaxAge: 60, ...(file ? { allowOverwrite: true, ifMatch: file.etag } : {}) });
  } else {
    throw new Error(USAGE);
  }
  // Read both again: what counts is what was stored.
  const after = await run("check", { query, store, token });
  if (!after.same) throw new Error("The two ledgers differ after copying. Keep saving paused and look at both.");
  return { ...after, done: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: "boolean" }, replace: { type: "boolean" } } });
  const token = process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (positionals.length !== 1 || !["prepare", "copy", "check", "back"].includes(positionals[0])) {
    console.error(USAGE);
    process.exit(1);
  }
  if (!process.env.DATABASE_URL || (!token && positionals[0] !== "prepare")) {
    console.error("Set DATABASE_URL and BLOB_READ_WRITE_TOKEN first.");
    process.exit(1);
  }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    console.log(await run(positionals[0], { query: (sql, params) => client.query(sql, params), token, write: values.write, replace: values.replace }));
    if (!values.write && positionals[0] !== "check") console.log("Nothing was changed. Add --write to do it.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
