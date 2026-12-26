import { currentAccess, recordAccess, type CheckedAccess } from "./freshness.js";
import { resolveWorkspaceSession } from "./workspace.js";

/** What this account may see. Reads the ledger only when it may have changed. */
export async function readerAccess(accountId: string): Promise<CheckedAccess> {
  const checked = await currentAccess(accountId);
  if (checked) return checked;
  const { envelope, session } = await resolveWorkspaceSession(accountId);
  return recordAccess(envelope, session);
}
