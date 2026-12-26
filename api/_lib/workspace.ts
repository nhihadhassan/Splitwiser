import { BlobPreconditionFailedError, del, get, head, put } from "@vercel/blob";
import type { MutationCommand, ReceiptAttachment, WorkspaceEnvelopeV3 } from "../../src/types.js";
import { applyFinancialMutation, changeIdOf, kindOf, receiptAfterEdit } from "../../src/domain.js";
import { authorizeMutation, sessionFor } from "./authorization.js";
import { clerkClient } from "./auth.js";
import { keepHourlyBackup } from "./backups.js";
import { announceRevision, spendWrites } from "./freshness.js";
import { HttpError } from "./http.js";
import { type LedgerChange, LedgerChangedError, readLedger, saveLedger, usesDatabase } from "./ledgerDatabase.js";
import { isReceiptPath } from "./receiptPaths.js";
import { validateMutation } from "./validation.js";

const WORKSPACE_PATH = "private/workspace-v3.json";
const MAX_MUTATION_IDS = 2_000;
const MAX_RETRIES = 4;

type StoredWorkspace = { envelope: WorkspaceEnvelopeV3; etag: string };

export function blobToken(): string {
  // The dedicated name preserves compatibility with the isolated preview store.
  // Production Blob provisioning supplies Vercel's standard name automatically.
  const token = process.env.SPLITWISER_BLOB_READ_WRITE_TOKEN?.trim()
    ?? process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new HttpError(503, "Private financial storage is not configured.");
  return token;
}

const MAX_RECEIPT_BYTES = 1_000_000;
const MAX_WORKSPACE_RECEIPT_BYTES = 512_000_000;

async function validateReceiptMutation(
  envelope: WorkspaceEnvelopeV3,
  accountId: string,
  personId: string,
  command: MutationCommand,
): Promise<{ command: MutationCommand; receiptUsageBytes: number; removedReceiptPaths: string[] }> {
  const mutation = command.mutation;
  if (mutation.type === "deleteExpense") {
    const receipt = envelope.state.expenses.find((expense) => expense.id === mutation.expenseId)?.receipt;
    return { command, receiptUsageBytes: Math.max(0, envelope.receiptUsageBytes - (receipt?.sizeBytes ?? 0)), removedReceiptPaths: receipt ? [receipt.storagePath] : [] };
  }
  if (mutation.type === "deleteGroup") {
    const receipts = envelope.state.expenses.filter((expense) => expense.groupId === mutation.groupId).flatMap((expense) => expense.receipt ? [expense.receipt] : []);
    return { command, receiptUsageBytes: Math.max(0, envelope.receiptUsageBytes - receipts.reduce((sum, receipt) => sum + receipt.sizeBytes, 0)), removedReceiptPaths: receipts.map((receipt) => receipt.storagePath) };
  }
  const untouched = { command, receiptUsageBytes: envelope.receiptUsageBytes, removedReceiptPaths: [] };
  if (mutation.type !== "addExpense" && mutation.type !== "updateExpense" && mutation.type !== "updateLinkedExpense" && mutation.type !== "attachReceipt") return untouched;
  const expenseId = mutation.type === "attachReceipt" ? mutation.expenseId : mutation.expense.id;
  const existing = envelope.state.expenses.find((expense) => expense.id === expenseId);
  // Re-adding an existing expense changes nothing, so it must not touch its receipt.
  if (mutation.type === "addExpense" && existing) return untouched;
  const previous = existing?.receipt;
  const withReceipt = (receipt: ReceiptAttachment): MutationCommand => ({
    ...command,
    mutation: mutation.type === "attachReceipt" ? { ...mutation, receipt } : { ...mutation, expense: { ...mutation.expense, receipt } },
  });
  if (mutation.type === "attachReceipt" && previous) {
    if (previous.id === mutation.receipt.id) return untouched;
    if (previous.id !== mutation.replaces) throw new HttpError(409, "Someone else added a photo to this cost.", "clash");
  }
  const receipt = mutation.type === "attachReceipt" ? mutation.receipt
    : mutation.type === "addExpense" ? mutation.expense.receipt
      : receiptAfterEdit(mutation, previous);
  // The edit was made without knowing about this photo, so it stays.
  if (receipt && receipt === previous) return { ...untouched, command: withReceipt(previous) };
  if (!receipt) return { command, receiptUsageBytes: Math.max(0, envelope.receiptUsageBytes - (previous?.sizeBytes ?? 0)), removedReceiptPaths: previous ? [previous.storagePath] : [] };
  if (previous && receipt.id === previous.id && receipt.storagePath === previous.storagePath) {
    // Same attachment: the stored file details stay as the server recorded them.
    const { mimeType, sizeBytes, width, height, createdBy, createdAt } = previous;
    return { ...untouched, command: withReceipt({ ...receipt, mimeType, sizeBytes, width, height, createdBy, createdAt }) };
  }
  const usedElsewhere = envelope.state.expenses.some((expense) => expense.id !== expenseId
    && (expense.receipt?.id === receipt.id || expense.receipt?.storagePath === receipt.storagePath));
  if (usedElsewhere || receipt.storagePath !== `private/receipts/${accountId}/${receipt.id}` || receipt.createdBy !== personId || receipt.width > 1600 || receipt.height > 1600 || receipt.width < 1 || receipt.height < 1) {
    throw new HttpError(400, "Receipt attachment metadata is invalid.", "invalid");
  }
  const metadata = await head(receipt.storagePath, { token: blobToken() }).catch((error: unknown) => {
    // A missing file will never appear: refuse the change rather than have it retried for ever.
    if (error instanceof Error && /does not exist/i.test(error.message)) throw new HttpError(400, "The receipt photo is no longer stored. Attach it again.", "invalid");
    throw error;
  });
  if (metadata.size > MAX_RECEIPT_BYTES || (metadata.contentType !== "image/jpeg" && metadata.contentType !== "image/webp")) {
    throw new HttpError(400, "Receipt must be a JPEG or WebP image no larger than 1 MB.", "invalid");
  }
  const receiptUsageBytes = envelope.receiptUsageBytes - (previous?.sizeBytes ?? 0) + metadata.size;
  if (receiptUsageBytes > MAX_WORKSPACE_RECEIPT_BYTES) throw new HttpError(413, "Receipt storage has reached its workspace safety limit.", "invalid");
  const normalizedReceipt = {
    ...receipt,
    mimeType: metadata.contentType as "image/jpeg" | "image/webp",
    sizeBytes: metadata.size,
    createdBy: personId,
    // Tells an edit made on an earlier photo from one that brings a newer photo.
    createdAt: Date.now(),
  };
  return {
    command: withReceipt(normalizedReceipt),
    receiptUsageBytes,
    removedReceiptPaths: previous ? [previous.storagePath] : [],
  };
}

function isWorkspaceEnvelope(value: unknown): value is WorkspaceEnvelopeV3 {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<WorkspaceEnvelopeV3>;
  return item.version === 3
    && Number.isInteger(item.revision)
    && typeof item.ownerPersonId === "string"
    && Array.isArray(item.accountLinks)
    && Array.isArray(item.appliedMutationIds)
    && typeof item.receiptUsageBytes === "number"
    && Boolean(item.state && Array.isArray(item.state.people) && Array.isArray(item.state.groups) && Array.isArray(item.state.expenses) && Array.isArray(item.state.settlements));
}

/** Two people saved at once and the other one was first. */
const cameSecond = (error: unknown) => error instanceof BlobPreconditionFailedError || error instanceof LedgerChangedError;

export async function readWorkspace(): Promise<StoredWorkspace> {
  if (usesDatabase()) {
    const envelope = await readLedger();
    if (!envelope) throw new HttpError(503, "The private workspace has not been migrated yet.");
    if (!isWorkspaceEnvelope(envelope)) throw new HttpError(500, "The private workspace is invalid.");
    return { envelope, etag: String(envelope.revision) };
  }
  const result = await get(WORKSPACE_PATH, {
    access: "private",
    token: blobToken(),
    useCache: false,
  });
  if (!result || result.statusCode !== 200) throw new HttpError(503, "The private workspace has not been migrated yet.");
  const envelope = (await new Response(result.stream).json()) as unknown;
  if (!isWorkspaceEnvelope(envelope)) throw new HttpError(500, "The private workspace is invalid.");
  // Blob reads return a weak ETag (`W/"…"`), while `put({ ifMatch })`
  // requires the corresponding strong validator. The resource is read with
  // caching disabled above, so stripping the weak prefix preserves the exact
  // version precondition without allowing a blind overwrite.
  return { envelope, etag: result.blob.etag.replace(/^W\//, "") };
}

async function writeWorkspace(envelope: WorkspaceEnvelopeV3, stored: StoredWorkspace, change: LedgerChange): Promise<void> {
  // While the ledger is being moved. Not a refusal: the change stays queued on the phone.
  if (process.env.LEDGER_PAUSED?.trim() === "1") {
    throw new HttpError(503, "Saving is paused for a few minutes. Your change is safe on this device and will be sent later.");
  }
  if (usesDatabase()) {
    await announceRevision(envelope.revision);
    await saveLedger(envelope, stored.envelope.revision, change);
    await keepHourlyBackup(stored.envelope, blobToken());
    return;
  }
  // Not a refusal: the change stays queued on the phone.
  if (!await spendWrites("ledger")) {
    throw new HttpError(503, "The free storage allowance is almost used up, so saving is paused. Your change is safe on this device and will be sent later.");
  }
  await announceRevision(envelope.revision);
  await put(WORKSPACE_PATH, JSON.stringify(envelope), {
    access: "private",
    token: blobToken(),
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
    ifMatch: stored.etag,
  });
  // After the save, so that only the phone that won the race makes the copy.
  await keepHourlyBackup(stored.envelope, blobToken());
}

async function invitedPersonId(accountId: string): Promise<string | null> {
  const { users } = clerkClient();
  const user = await users.getUser(accountId).catch(async (error: unknown) => {
    if ((error as { status?: number }).status !== 404) throw error;
    // Someone moved from Clerk's development setup is listed under a new ID there.
    const { data } = await users.getUserList({ externalId: [accountId], limit: 1 });
    return data[0];
  });
  const value = user?.publicMetadata.splitwiserPersonId;
  return typeof value === "string" && value.length <= 128 ? value : null;
}

export async function resolveWorkspaceSession(accountId: string): Promise<StoredWorkspace & { session: ReturnType<typeof sessionFor> }> {
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    const stored = await readWorkspace();
    try {
      return { ...stored, session: sessionFor(stored.envelope, accountId) };
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 403) throw error;
    }

    if (stored.envelope.accountLinks.some((link) => link.accountId === accountId && link.status === "disabled")) {
      throw new HttpError(403, "This account no longer has access to FairShare.");
    }
    const ownerAccountId = process.env.SPLITWISER_OWNER_USER_ID?.trim();
    const personId = accountId === ownerAccountId
      ? stored.envelope.ownerPersonId
      : await invitedPersonId(accountId);
    if (!personId || !stored.envelope.state.people.some((person) => person.id === personId)) {
      throw new HttpError(403, "This account does not have an accepted invitation.");
    }
    if (stored.envelope.accountLinks.some((link) => link.personId === personId && link.status === "active")) {
      throw new HttpError(409, "This person has already been claimed by another account.");
    }
    const role = personId === stored.envelope.ownerPersonId ? "owner" as const : "member" as const;
    const envelope: WorkspaceEnvelopeV3 = {
      ...stored.envelope,
      revision: stored.envelope.revision + 1,
      updatedAt: new Date().toISOString(),
      accountLinks: [...stored.envelope.accountLinks, { accountId, personId, role, status: "active", linkedAt: Date.now() }],
      state: {
        ...stored.envelope.state,
        people: stored.envelope.state.people.map((person) => person.id === personId ? { ...person, claimed: true } : person),
      },
    };
    try {
      await writeWorkspace(envelope, stored, { kind: "linkAccount", personId, at: Date.now() });
      return { envelope, etag: stored.etag, session: sessionFor(envelope, accountId) };
    } catch (error) {
      if (!cameSecond(error)) throw error;
    }
  }
  throw new HttpError(409, "The workspace changed while linking this account. Please try again.", "busy");
}

const isId = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 160;

/** Anyone who signs in can be asked to confirm a payment, including accounts linked before "claimed" was recorded. */
function withAccounts({ state, accountLinks }: WorkspaceEnvelopeV3): WorkspaceEnvelopeV3["state"] {
  const linked = new Set(accountLinks.filter((link) => link.status === "active").map((link) => link.personId));
  if (state.people.every((person) => person.claimed || !linked.has(person.id))) return state;
  return { ...state, people: state.people.map((person) => linked.has(person.id) ? { ...person, claimed: true } : person) };
}

function addsExistingId(state: WorkspaceEnvelopeV3["state"], mutation: MutationCommand["mutation"]): boolean {
  switch (mutation.type) {
    case "addExpense": return state.expenses.some((item) => item.id === mutation.expense.id);
    case "addSettlement": return state.settlements.some((item) => item.id === mutation.settlement.id);
    case "addPerson": return state.people.some((item) => item.id === mutation.person.id);
    case "addGroup": return state.groups.some((item) => item.id === mutation.group.id);
    case "addTripItems": return Boolean(state.tripItems?.some((item) => mutation.items.some((added) => added.id === item.id)));
    default: return false;
  }
}

/** An edit that opens or closes a group is held to the same rule as closing a trip. */
function changesGroupStatus(state: WorkspaceEnvelopeV3["state"], mutation: MutationCommand["mutation"]): boolean {
  if (mutation.type !== "updateGroup") return false;
  const current = state.groups.find((group) => group.id === mutation.group.id);
  return Boolean(current) && ((current!.status ?? "open") !== (mutation.group.status ?? "open") || current!.closedAt !== mutation.group.closedAt);
}

/**
 * True when nothing has happened since the sender looked, apart from the changes
 * it says it had queued ahead. Counting revisions alone is not enough: a refused
 * change and someone else's saved one would cancel out.
 */
function isUpToDate(envelope: WorkspaceEnvelopeV3, command: MutationCommand): boolean {
  if (command.baseRevision !== envelope.revision) return false;
  const after = command.after;
  if (!after?.length) return true;
  const recent = new Set(envelope.appliedMutationIds.slice(-after.length));
  return after.every((id) => recent.has(id));
}

export async function applyMutationCommand(accountId: string, command: MutationCommand): Promise<WorkspaceEnvelopeV3> {
  if (!command || typeof command.id !== "string" || command.id.length < 8 || command.id.length > 160 || !Number.isInteger(command.baseRevision) || !command.mutation
    || (command.basedOnChangeId !== undefined && !isId(command.basedOnChangeId))
    || (command.after !== undefined && !(Array.isArray(command.after) && command.after.length <= MAX_MUTATION_IDS && command.after.every(isId)))) {
    throw new HttpError(400, "Mutation command is invalid.", "invalid");
  }
  validateMutation(command.mutation);
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    const stored = await resolveWorkspaceSession(accountId);
    if (stored.envelope.appliedMutationIds.includes(command.id)) return stored.envelope;
    const kind = kindOf(command);
    // Only the owner may edit a group, so only the owner may learn that its status differs.
    const strict = kind === "strict" || (stored.session.role === "owner" && changesGroupStatus(stored.envelope.state, command.mutation));
    if (strict && !isUpToDate(stored.envelope, command)) {
      throw new HttpError(409, "This item changed on another device. Refresh before trying again.", "stale");
    }
    authorizeMutation(stored.envelope, stored.session, command);
    if (kind === "add" && addsExistingId(stored.envelope.state, command.mutation)) {
      throw new HttpError(409, "This has already been added.", "invalid");
    }
    if (kind === "item") {
      const current = changeIdOf(stored.envelope.state, command.mutation);
      if (current === undefined) throw new HttpError(404, "This was removed on another device.", "gone");
      if (current !== command.basedOnChangeId) throw new HttpError(409, "Someone else changed this.", "clash");
    }
    const validated = await validateReceiptMutation(stored.envelope, accountId, stored.session.personId, command);
    const now = Date.now();
    let state: WorkspaceEnvelopeV3["state"];
    try {
      state = applyFinancialMutation(withAccounts(stored.envelope), validated.command.mutation, stored.session.personId, now, command.id);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : "Financial mutation is invalid.", "invalid");
    }
    const envelope: WorkspaceEnvelopeV3 = {
      ...stored.envelope,
      revision: stored.envelope.revision + 1,
      updatedAt: new Date().toISOString(),
      appliedMutationIds: [...stored.envelope.appliedMutationIds, command.id].slice(-MAX_MUTATION_IDS),
      receiptUsageBytes: validated.receiptUsageBytes,
      state,
    };
    try {
      await writeWorkspace(envelope, stored, { kind: command.mutation.type, personId: stored.session.personId, at: now, command: validated.command });
      const removable = validated.removedReceiptPaths.filter(isReceiptPath);
      if (removable.length) {
        void del(removable, { token: blobToken() }).catch(() => undefined);
      }
      return envelope;
    } catch (error) {
      if (!cameSecond(error)) throw error;
    }
  }
  throw new HttpError(409, "The workspace is busy. Refresh and try again.", "busy");
}
