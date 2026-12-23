import { del, list } from "@vercel/blob";
import type { WorkspaceEnvelopeV3 } from "../../src/types.js";
import { HttpError } from "./http.js";

export const MAX_UNATTACHED_RECEIPTS = 30;
/** Long enough that an expense queued offline still finds its image. */
const UNATTACHED_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Removes an account's long-abandoned uploads and caps the ones still waiting. */
export async function assertUploadAllowance(
  envelope: WorkspaceEnvelopeV3,
  accountId: string,
  token: string,
  now = Date.now(),
): Promise<void> {
  const attached = new Set(envelope.state.expenses.flatMap((expense) => expense.receipt ? [expense.receipt.storagePath] : []));
  const stale: string[] = [];
  let waiting = 0;
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: `private/receipts/${accountId}/`, token, cursor });
    for (const blob of page.blobs) {
      if (attached.has(blob.pathname)) continue;
      if (now - blob.uploadedAt.getTime() > UNATTACHED_LIFETIME_MS) stale.push(blob.pathname);
      else waiting += 1;
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  if (stale.length) await del(stale, { token });
  if (waiting >= MAX_UNATTACHED_RECEIPTS) throw new HttpError(429, "Too many receipt uploads are not attached to an expense. Try again later.");
}
