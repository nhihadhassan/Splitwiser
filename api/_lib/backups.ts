import { get, list, put } from "@vercel/blob";
import type { BackupSummary, WorkspaceEnvelopeV3 } from "../../src/types.js";
import { spendWrites } from "./freshness.js";
import { HttpError } from "./http.js";

const HOUR_MS = 60 * 60 * 1000;
const PREFIX = "private/backups/hour-";
const BACKUP_TIMEOUT_MS = 4_000;

/** Fourteen days of hours. Each file is replaced when a change is made in that hour of the next round,
 * so old copies never have to be listed or cleaned up, which would use the storage allowance. */
export const BACKUP_SLOTS = 14 * 24;

const pathFor = (slot: number) => `${PREFIX}${String(slot).padStart(3, "0")}.json`;
const hourOf = (time: number) => Math.floor(time / HOUR_MS);

/** Keeps the ledger as it was before the first save of each hour. Never blocks the save itself. */
export async function keepHourlyBackup(previous: WorkspaceEnvelopeV3, token: string, now = Date.now()): Promise<void> {
  if (hourOf(Date.parse(previous.updatedAt)) === hourOf(now)) return;
  if (!await spendWrites("backup")) return;
  // The ledger is already saved, so the phone must not wait through the storage library's minutes of retries.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("The backup took too long."));
      controller.abort();
    }, BACKUP_TIMEOUT_MS);
  });
  try {
    await Promise.race([tooSlow, put(pathFor(hourOf(now) % BACKUP_SLOTS), JSON.stringify(previous), {
      access: "private",
      token,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
      abortSignal: controller.signal,
    })]);
  } catch (error) {
    console.error("The hourly backup could not be saved.", error);
  } finally {
    clearTimeout(timer);
  }
}

export async function listBackups(token: string): Promise<BackupSummary[]> {
  const { blobs } = await list({ prefix: PREFIX, token });
  return blobs
    .map((blob) => ({ slot: Number(blob.pathname.slice(PREFIX.length, -".json".length)), savedAt: blob.uploadedAt.toISOString(), sizeBytes: blob.size }))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function readBackup(slot: number, token: string): Promise<WorkspaceEnvelopeV3> {
  if (!Number.isInteger(slot) || slot < 0 || slot >= BACKUP_SLOTS) throw new HttpError(400, "Choose a backup from the list.", "invalid");
  const result = await get(pathFor(slot), { access: "private", token, useCache: false });
  if (!result || result.statusCode !== 200) throw new HttpError(404, "That backup is no longer stored.", "gone");
  return await new Response(result.stream).json() as WorkspaceEnvelopeV3;
}
