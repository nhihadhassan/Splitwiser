import type { AppState, AuthorizedSnapshot, FinancialMutation, MutationCommand, RefusalCode, SessionProfile, TripItem } from "./types";
import { applyFinancialMutation, changeIdOf, itemFor, kindOf, MUTATION_KINDS, NO_CHANGE_ID } from "./domain";
import { CloudSyncError, isRefusal } from "./cloud";
import { clearPhotos, countPhotos } from "./photos";
import { forgetUnfinishedLines } from "./quickAdd";
import { exactMoney as formatMoney } from "./utils/money";

const DATABASE_NAME = "splitwiser-private-v3";
const STORE_NAME = "accounts";
const accountWrites = new Map<string, Promise<void>>();

const LAST_ACCOUNT_KEY = "fairshare:last-account";

/** Whose saved ledger to open when sign-in cannot be reached. */
export function lastAccount(): string | null {
  try { return localStorage.getItem(LAST_ACCOUNT_KEY); } catch { return null; }
}

/** Null after a deliberate sign-out. */
export function rememberAccount(accountId: string | null): void {
  try {
    if (accountId) localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
    else localStorage.removeItem(LAST_ACCOUNT_KEY);
  } catch {
    // Without it the app still works, but only opens with internet.
  }
}

/** A change that was not applied, kept until the person decides what to do. */
export interface ParkedChange {
  command: MutationCommand;
  code: RefusalCode;
  reason: string;
  /** Id of the held change this one builds on. */
  dependsOn?: string;
  at: number;
}

export interface OfflineQueue {
  outbox: MutationCommand[];
  parked: ParkedChange[];
  /** Queued ids some window has started sending, so they can no longer be unsent. */
  attempted: string[];
}

/** Queue edits are differences, so one window never overwrites another's. */
export interface QueueChange {
  add?: MutationCommand[];
  /** Sent, or discarded by the person. */
  remove?: string[];
  /** Held changes replaced by new commands. Ignored if another window got there first. */
  requeue?: { from: string[]; commands: MutationCommand[] };
  park?: { id: string; code: RefusalCode; reason: string; at: number };
  /** Marks the next command to send as started. */
  claim?: boolean;
  undo?: string;
}

export interface OfflineAccountRecord {
  accountId: string;
  revision: number;
  /** Absent while access is locked: only unsent changes stay on the device. */
  state?: AppState;
  outbox: MutationCommand[];
  /** Stored under a key of its own, so older versions of the app leave it alone. */
  parked?: ParkedChange[];
  attempted?: string[];
  /** Queued ids `state` already shows. The queue is stored first, so closing the app can leave it ahead. */
  applied?: string[];
  session?: SessionProfile;
  /** Set only while `state` is exactly what the server sent for `revision`. */
  confirmed?: { at: number; updatedAt: string };
  updatedAt: number;
}

export function cachedSessionFor(record: OfflineAccountRecord, accountId: string): SessionProfile | null {
  if (record.accountId !== accountId || record.session?.accountId !== accountId) return null;
  const session = record.session;
  return record.state?.people.some((person) => person.id === session.personId) ? session : null;
}

export function unsentCount(record: Pick<OfflineAccountRecord, "outbox" | "parked"> | null | undefined): number {
  return (record?.outbox.length ?? 0) + (record?.parked?.length ?? 0);
}

function describe(mutation: FinancialMutation, state: AppState): string {
  const item = itemFor(state, mutation);
  const named = (value: unknown) => (value as { description?: string; name?: string } | undefined);
  switch (mutation.type) {
    case "addExpense": return `Add “${mutation.expense.description}”, ${formatMoney(mutation.expense.amount, mutation.expense.homeCurrency)}`;
    case "updateExpense": return `Edit “${mutation.expense.description}”, ${formatMoney(mutation.expense.amount, mutation.expense.homeCurrency)}`;
    case "updateLinkedExpense": return `Edit “${mutation.expense.description}” from reconciliation`;
    case "deleteExpense": return `Delete “${named(item)?.description ?? "a cost"}”`;
    case "attachReceipt": return `Add a photo to “${named(item)?.description ?? "a cost"}”`;
    case "pickItems": return `Your items in “${named(item)?.description ?? "a cost"}”`;
    case "addSettlement": return `Payment of ${formatMoney(mutation.settlement.amount, mutation.settlement.currency)}`;
    case "deleteSettlement": return "Delete a payment";
    case "confirmSettlement": return "Say a payment arrived";
    case "setPayPal": return "Your PayPal name";
    case "addPerson": return `Add ${mutation.person.name}`;
    case "addGroup": return `Create group “${mutation.group.name}”`;
    case "updateGroup": return `Edit group “${mutation.group.name}”`;
    case "deleteGroup": return `Delete group “${state.groups.find((group) => group.id === mutation.groupId)?.name ?? "a group"}”`;
    case "setTripStatus": return `${mutation.status === "closed" ? "Close" : "Reopen"} “${state.groups.find((group) => group.id === mutation.groupId)?.name ?? "a trip"}”`;
    case "updateReconciliation": return "Reconciliation changes";
    case "addTripItems": return mutation.items.length === 1 ? `Add “${mutation.items[0].title}”` : `Add ${mutation.items.length} things to the trip`;
    case "updateTripItem": return `Edit “${mutation.item.title}”`;
    case "deleteTripItem": return `Remove “${(item as TripItem | undefined)?.title ?? "a place"}”`;
    case "setTripMarks": return "Your votes and ticks";
  }
}

/** The payload's own change id is only used to work out what the edit was built on. */
function withoutChangeId(mutation: FinancialMutation): FinancialMutation {
  const strip = <T extends { lastChangeId?: string }>({ lastChangeId: _ignored, ...item }: T) => item as T;
  if ("expense" in mutation) return { ...mutation, expense: strip(mutation.expense) };
  if ("group" in mutation) return { ...mutation, group: strip(mutation.group) };
  if ("settlement" in mutation) return { ...mutation, settlement: strip(mutation.settlement) };
  if ("item" in mutation) return { ...mutation, item: strip(mutation.item) };
  if ("items" in mutation) return { ...mutation, items: mutation.items.map(strip) };
  return mutation;
}

/**
 * Fixes what an edit was built on at the moment it is made. It is never
 * refreshed afterwards: that would overwrite whatever someone else did since.
 */
export function createCommand(state: AppState, outbox: MutationCommand[], revision: number, mutation: FinancialMutation, id: string = crypto.randomUUID()): MutationCommand {
  const command: MutationCommand = {
    id,
    baseRevision: revision + outbox.length,
    createdAt: Date.now(),
    mutation: withoutChangeId(mutation),
    label: describe(mutation, state),
  };
  const kind = MUTATION_KINDS[mutation.type];
  if (kind === "item") {
    command.basedOnChangeId = mutation.type === "updateExpense"
      // An edit form keeps the change id of the version it was opened on.
      ? mutation.expense.lastChangeId ?? NO_CHANGE_ID
      : mutation.type === "updateTripItem"
      ? mutation.item.lastChangeId ?? NO_CHANGE_ID
      : (mutation.type === "updateGroup" ? mutation.group.lastChangeId : undefined) ?? changeIdOf(state, mutation) ?? NO_CHANGE_ID;
  }
  if (kind === "strict" || mutation.type === "updateGroup") command.after = outbox.map((item) => item.id);
  return command;
}

export function rebaseOfflineOutbox(commands: MutationCommand[], revision: number): MutationCommand[] {
  return commands.map((command, index) => ({ ...command, baseRevision: revision + index }));
}

export function replayOfflineOutbox(state: AppState, commands: MutationCommand[], actorPersonId: string): AppState {
  return commands.reduce((current, command) => {
    // Someone else's newer version stays on screen until the server has answered.
    if (command.basedOnChangeId !== undefined && changeIdOf(current, command.mutation) !== command.basedOnChangeId) return current;
    try {
      return applyFinancialMutation(current, command.mutation, actorPersonId, command.createdAt, command.id);
    } catch {
      // No longer fits. It stays queued for the server to refuse, with a reason.
      return current;
    }
  }, state);
}

export function cancelQueuedExpenseCreate(commands: MutationCommand[], commandId: string): { commands: MutationCommand[]; expenseId: string | null } {
  const index = commands.findIndex((item) => item.id === commandId);
  const command = commands[index];
  if (!command || command.mutation.type !== "addExpense") return { commands, expenseId: null };
  const expenseId = command.mutation.expense.id;
  const remaining = commands.slice(index + 1).filter(({ mutation }) => {
    switch (mutation.type) {
      case "updateExpense":
      case "updateLinkedExpense":
        return mutation.expense.id !== expenseId;
      case "deleteExpense":
      case "pickItems":
      case "attachReceipt":
        return mutation.expenseId !== expenseId;
      default:
        return true;
    }
  });
  const removed = new Set(commands.slice(index).filter((item) => !remaining.includes(item)).map((item) => item.id));
  // Commands from older versions carry no list of what was ahead of them.
  const legacy = rebaseOfflineOutbox(remaining, command.baseRevision);
  return {
    commands: [...commands.slice(0, index), ...remaining.map((item, position) => {
      if (!item.after) return item.basedOnChangeId ? item : legacy[position];
      const after = item.after.filter((id) => !removed.has(id));
      return { ...item, after, baseRevision: item.baseRevision - (item.after.length - after.length) };
    })],
    expenseId,
  };
}

function createdIds(mutation: FinancialMutation): string[] {
  switch (mutation.type) {
    case "addExpense": return [mutation.expense.id];
    case "addSettlement": return [mutation.settlement.id];
    case "addPerson": return [mutation.person.id];
    case "addGroup": return [mutation.group.id];
    case "addTripItems": return mutation.items.map((item) => item.id);
    default: return [];
  }
}

function usedIds(mutation: FinancialMutation): Array<string | null> {
  switch (mutation.type) {
    case "addExpense":
    case "updateExpense":
    case "updateLinkedExpense": return [mutation.expense.id, mutation.expense.groupId, ...mutation.expense.splits.map((split) => split.personId)];
    case "deleteExpense":
    case "pickItems":
    case "attachReceipt": return [mutation.expenseId];
    case "addSettlement": return [mutation.settlement.groupId, mutation.settlement.fromId, mutation.settlement.toId];
    case "deleteSettlement":
    case "confirmSettlement": return [mutation.settlementId];
    case "addGroup":
    case "updateGroup": return [mutation.group.id, ...mutation.group.memberIds];
    case "deleteGroup":
    case "setTripStatus":
    // Not the marked items: the server skips a mark whose item never arrived.
    case "setTripMarks": return [mutation.groupId];
    case "addTripItems": return mutation.items.map((item) => item.groupId);
    case "updateTripItem": return [mutation.item.id];
    case "deleteTripItem": return [mutation.itemId];
    default: return [];
  }
}

const writesReconciliation = (mutation: FinancialMutation) => mutation.type === "updateReconciliation" || mutation.type === "updateLinkedExpense";

function dependsOn(command: MutationCommand, earlier: MutationCommand): boolean {
  return command.basedOnChangeId === earlier.id
    || createdIds(earlier.mutation).some((id) => usedIds(command.mutation).includes(id))
    || (writesReconciliation(command.mutation) && writesReconciliation(earlier.mutation));
}

/** A held change and everything built on it. */
export function familyOf(parked: ParkedChange[], id: string): ParkedChange[] {
  return parked.filter((entry) => entry.command.id === id || entry.dependsOn === id);
}

function park(queue: OfflineQueue, { id, code, reason, at }: NonNullable<QueueChange["park"]>): OfflineQueue {
  const index = queue.outbox.findIndex((command) => command.id === id);
  if (index < 0) return queue;
  const rootOf = (entry: ParkedChange) => entry.dependsOn ?? entry.command.id;
  const command = queue.outbox[index];
  const blocker = queue.parked.find((entry) => dependsOn(command, entry.command));
  const held: ParkedChange[] = [{ command, code, reason, at, ...(blocker && { dependsOn: rootOf(blocker) }) }];
  const rest = queue.outbox.slice(0, index);
  for (const later of queue.outbox.slice(index + 1)) {
    const cause = held.find((entry) => dependsOn(later, entry.command));
    if (cause) held.push({ command: later, code, reason: "Waiting on an earlier change that was held back.", dependsOn: rootOf(cause), at });
    // It needed the latest ledger, and what it was queued behind did not happen.
    else if (kindOf(later) === "strict") held.push({ command: later, code: "stale", reason: "An earlier change was held back, so this was not sent.", at });
    else {
      // Held changes no longer count towards the revision this one expects.
      const ahead = new Set(held.map((entry) => entry.command.id));
      rest.push({ ...later, baseRevision: later.baseRevision - ahead.size, ...(later.after && { after: later.after.filter((item) => !ahead.has(item)) }) });
    }
  }
  const ids = new Set(held.map((entry) => entry.command.id));
  return { outbox: rest, parked: [...queue.parked, ...held], attempted: queue.attempted.filter((item) => !ids.has(item)) };
}

/**
 * Votes still waiting join the ones made just before, so ticking a whole list is
 * one save. The joined change takes the newer id: a saved screen that only shows
 * the older votes then knows to apply it again, which is harmless.
 */
function joinMarks(outbox: MutationCommand[], added: MutationCommand[], attempted: string[]): MutationCommand[] {
  return added.reduce((queue, command) => {
    const last = queue[queue.length - 1];
    const { mutation } = command;
    if (mutation.type !== "setTripMarks" || last?.mutation.type !== "setTripMarks" || last.mutation.groupId !== mutation.groupId || attempted.includes(last.id)) return [...queue, command];
    const marks = new Map([...last.mutation.marks, ...mutation.marks].map((mark) => [`${mark.mark}:${mark.itemId}`, mark]));
    return [...queue.slice(0, -1), { ...command, baseRevision: last.baseRevision, mutation: { ...mutation, marks: [...marks.values()] } }];
  }, outbox);
}

/** Only votes and ticks are waiting, and more taps usually follow. */
export const onlyMarks = (outbox: MutationCommand[]) => outbox.length > 0 && outbox.every((command) => command.mutation.type === "setTripMarks");

/** Returns the same object when nothing changed. `removed` lists what an undo took out. */
export function applyQueueChange(current: OfflineQueue, change: QueueChange): { queue: OfflineQueue; removed: string[] } {
  let queue = current;
  let removed: string[] = [];
  const without = (from: OfflineQueue, ids: Set<string>): OfflineQueue => ({
    outbox: from.outbox.filter((command) => !ids.has(command.id)),
    parked: from.parked.filter((entry) => !ids.has(entry.command.id)),
    attempted: from.attempted.filter((id) => !ids.has(id)),
  });
  const known = new Set([...queue.outbox, ...queue.parked.map((entry) => entry.command)].map((command) => command.id));
  const added = change.add?.filter((command) => !known.has(command.id)) ?? [];
  if (added.length) queue = { ...queue, outbox: joinMarks(queue.outbox, added, queue.attempted) };
  if (change.remove?.length) {
    const ids = new Set(change.remove);
    if ([...queue.outbox, ...queue.parked.map((entry) => entry.command)].some((command) => ids.has(command.id))) queue = without(queue, ids);
  }
  if (change.requeue) {
    const { from, commands } = change.requeue;
    const held = new Set(queue.parked.map((entry) => entry.command.id));
    if (from.every((id) => held.has(id))) {
      queue = without(queue, new Set(from));
      queue = { ...queue, outbox: [...queue.outbox, ...commands] };
    }
  }
  if (change.park) queue = park(queue, change.park);
  if (change.undo) {
    const id = change.undo;
    if (queue.parked.some((entry) => entry.command.id === id)) {
      removed = familyOf(queue.parked, id).map((entry) => entry.command.id);
      queue = without(queue, new Set(removed));
    } else if (!queue.attempted.includes(id)) {
      const { commands } = cancelQueuedExpenseCreate(queue.outbox, id);
      if (commands !== queue.outbox) {
        const kept = new Set(commands.map((command) => command.id));
        removed = queue.outbox.filter((command) => !kept.has(command.id)).map((command) => command.id);
        queue = { ...queue, outbox: commands };
      }
    }
  }
  const next = change.claim ? queue.outbox[0] : undefined;
  if (next && !queue.attempted.includes(next.id)) queue = { ...queue, attempted: [...queue.attempted, next.id] };
  return { queue, removed };
}

export interface FlushIO {
  aborted: () => boolean;
  online: () => boolean;
  /** Commands queued in this window's memory. */
  pending: () => number;
  revision: () => number;
  setRevision: (revision: number) => void;
  /** Applies a change to stored and in-memory queues; returns the stored result. */
  commit: (change: QueueChange) => Promise<{ queue: OfflineQueue }>;
  send: (command: MutationCommand) => Promise<AuthorizedSnapshot>;
  load: () => Promise<AuthorizedSnapshot>;
  adopt: (snapshot: AuthorizedSnapshot) => void;
}

const CODE_BY_STATUS: Record<number, RefusalCode> = { 403: "forbidden", 404: "gone", 409: "stale" };
const MAX_REBASES = 3;

/**
 * Sends the queue one command at a time. A refused command is parked and the
 * rest carry on; anything that might work later throws and stays queued.
 */
export async function flushQueue(io: FlushIO): Promise<void> {
  let rebases = 0;
  while (!io.aborted() && io.online() && io.pending() > 0) {
    // Claiming reads what is stored: another window may have dealt with it.
    const { queue } = await io.commit({ claim: true });
    if (io.aborted()) return;
    const command = queue.outbox[0];
    if (!command) continue;
    const revision = io.revision();
    const additive = kindOf(command) === "add";
    let snapshot: AuthorizedSnapshot;
    try {
      // Additions never clash, so they may carry the latest revision (older servers need it).
      snapshot = await io.send(additive ? { ...command, baseRevision: revision } : command);
    } catch (error) {
      if (!isRefusal(error) || io.aborted()) throw error;
      let latest: AuthorizedSnapshot;
      try {
        latest = await io.load();
      } catch (loadError) {
        // A refused account and a refused change both answer 403. If it cannot be told apart, hide the ledger.
        if (error.status === 403 && !(loadError instanceof CloudSyncError && loadError.accessDenied)) throw new CloudSyncError(error.message, 403, true);
        throw loadError;
      }
      if (io.aborted()) return;
      if (additive && !error.code && error.status === 409 && latest.revision !== revision && rebases < MAX_REBASES) {
        rebases += 1;
        io.setRevision(latest.revision);
        continue;
      }
      const parked = io.commit({ park: { id: command.id, code: error.code ?? CODE_BY_STATUS[error.status] ?? "invalid", reason: error.message, at: Date.now() } });
      io.adopt(latest);
      await parked;
      continue;
    }
    if (io.aborted()) return;
    const removed = io.commit({ remove: [command.id] });
    io.adopt(snapshot);
    await removed;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "accountId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Offline storage could not be opened."));
  });
}

async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = operation(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("Offline storage request failed."));
    });
  } finally {
    database.close();
  }
}

const parkedKey = (accountId: string) => `parked:${accountId}`;
type ParkedRecord = Pick<OfflineAccountRecord, "accountId" | "revision" | "outbox" | "parked" | "updatedAt">;

async function writeAccount(accountId: string, operation: (store: IDBObjectStore) => IDBRequest): Promise<void> {
  const previous = accountWrites.get(accountId) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => { await transaction("readwrite", operation); });
  accountWrites.set(accountId, write);
  try {
    await write;
  } finally {
    if (accountWrites.get(accountId) === write) accountWrites.delete(accountId);
  }
}

/** Reads both of an account's records and lets `use` write them, all in one transaction. */
function readBoth(
  store: IDBObjectStore,
  accountId: string,
  use: (record: OfflineAccountRecord | undefined, held: ParkedRecord | undefined) => void,
): IDBRequest {
  const read = store.get(accountId) as IDBRequest<OfflineAccountRecord | undefined>;
  read.onsuccess = () => {
    const held = store.get(parkedKey(accountId)) as IDBRequest<ParkedRecord | undefined>;
    held.onsuccess = () => use(read.result, held.result);
  };
  return read;
}

export async function loadOfflineAccount(accountId: string): Promise<OfflineAccountRecord | null> {
  await accountWrites.get(accountId)?.catch(() => undefined);
  let found: OfflineAccountRecord | null = null;
  await transaction("readonly", (store) => readBoth(store, accountId, (record, held) => {
    if (!record && !held) return;
    const account = record ?? { accountId, revision: held!.revision, outbox: [], updatedAt: held!.updatedAt };
    found = held?.parked?.length ? { ...account, parked: held.parked } : account;
  }));
  return found;
}

/** Changes and photos on this device that never reached the server, for one account or for every one. */
export async function countUnsentChanges(accountId?: string): Promise<number> {
  const records = accountId
    ? [await loadOfflineAccount(accountId)]
    : await transaction<OfflineAccountRecord[]>("readonly", (store) => store.getAll());
  return records.reduce((total, record) => total + unsentCount(record), 0) + await countPhotos(accountId).catch(() => 0);
}

/** Merges a change into the stored queue inside one transaction. */
export async function updateOfflineQueue(accountId: string, change: QueueChange, revision: number): Promise<{ queue: OfflineQueue; removed: string[] }> {
  let result = { queue: { outbox: [], parked: [], attempted: [] } as OfflineQueue, removed: [] as string[] };
  await writeAccount(accountId, (store) => readBoth(store, accountId, (record, held) => {
    const current: OfflineQueue = { outbox: record?.outbox ?? [], parked: held?.parked ?? [], attempted: record?.attempted ?? [] };
    result = applyQueueChange(current, change);
    const { queue } = result;
    if (queue === current) return;
    // Never recreate an emptied record: it may just have been signed out.
    if (record || queue.outbox.length) {
      store.put({ ...(record ?? { accountId, revision }), outbox: queue.outbox, attempted: queue.attempted, updatedAt: Date.now() });
    }
    if (queue.parked.length) store.put({ accountId: parkedKey(accountId), revision, outbox: [], parked: queue.parked, updatedAt: Date.now() } satisfies ParkedRecord);
    else if (held) store.delete(parkedKey(accountId));
  }));
  return result;
}

/** Saves the ledger snapshot. A stored queue is left exactly as it is. */
export async function saveOfflineAccount(snapshot: Omit<OfflineAccountRecord, "outbox" | "parked" | "attempted">): Promise<void> {
  await writeAccount(snapshot.accountId, (store) => {
    const read = store.get(snapshot.accountId) as IDBRequest<OfflineAccountRecord | undefined>;
    read.onsuccess = () => {
      store.put({ ...snapshot, outbox: read.result?.outbox ?? [], attempted: read.result?.attempted ?? [] });
    };
    return read;
  });
}

/** Removes the cached ledger after access is rejected, keeping only unsent changes. */
export async function lockOfflineAccount(accountId: string): Promise<void> {
  await writeAccount(accountId, (store) => {
    const read = store.get(accountId) as IDBRequest<OfflineAccountRecord | undefined>;
    // Read and write in one transaction so another tab cannot save in between.
    read.onsuccess = () => {
      const record = read.result;
      if (!record?.outbox.length) {
        store.delete(accountId);
        return;
      }
      store.put({ accountId, revision: record.revision, outbox: record.outbox, attempted: record.attempted ?? [], updatedAt: Date.now() } satisfies OfflineAccountRecord);
    };
    return read;
  });
}

/** Deletes everything, including unsent changes. Only for a deliberate sign-out. */
export async function clearOfflineAccount(accountId: string): Promise<void> {
  forgetUnfinishedLines(accountId);
  await clearPhotos(accountId).catch(() => undefined);
  await writeAccount(accountId, (store) => {
    store.delete(parkedKey(accountId));
    return store.delete(accountId);
  });
}
