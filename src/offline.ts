import type { AppState, MutationCommand, SessionProfile } from "./types";
import { applyFinancialMutation } from "./domain";

const DATABASE_NAME = "splitwiser-private-v3";
const STORE_NAME = "accounts";
const accountWrites = new Map<string, Promise<void>>();

export interface OfflineAccountRecord {
  accountId: string;
  revision: number;
  /** Absent while access is locked: only unsent changes stay on the device. */
  state?: AppState;
  outbox: MutationCommand[];
  session?: SessionProfile;
  updatedAt: number;
}

export function cachedSessionFor(record: OfflineAccountRecord, accountId: string): SessionProfile | null {
  if (record.accountId !== accountId || record.session?.accountId !== accountId) return null;
  const session = record.session;
  return record.state?.people.some((person) => person.id === session.personId) ? session : null;
}

export function rebaseOfflineOutbox(commands: MutationCommand[], revision: number): MutationCommand[] {
  return commands.map((command, index) => ({ ...command, baseRevision: revision + index }));
}

export function replayOfflineOutbox(state: AppState, commands: MutationCommand[], actorPersonId: string): AppState {
  return commands.reduce(
    (current, command) => applyFinancialMutation(current, command.mutation, actorPersonId, command.createdAt),
    state,
  );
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
        return mutation.expenseId !== expenseId;
      default:
        return true;
    }
  });
  return {
    commands: [...commands.slice(0, index), ...rebaseOfflineOutbox(remaining, command.baseRevision)],
    expenseId,
  };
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

export async function loadOfflineAccount(accountId: string): Promise<OfflineAccountRecord | null> {
  await accountWrites.get(accountId)?.catch(() => undefined);
  return (await transaction("readonly", (store) => store.get(accountId))) ?? null;
}

/** Changes on this device that never reached the server, for every account. */
export async function countUnsentChanges(): Promise<number> {
  const records = await transaction<OfflineAccountRecord[]>("readonly", (store) => store.getAll());
  return records.reduce((total, record) => total + record.outbox.length, 0);
}

async function writeAccount<T>(accountId: string, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<void> {
  const previous = accountWrites.get(accountId) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => { await transaction("readwrite", operation); });
  accountWrites.set(accountId, write);
  try {
    await write;
  } finally {
    if (accountWrites.get(accountId) === write) accountWrites.delete(accountId);
  }
}

export async function saveOfflineAccount(record: OfflineAccountRecord): Promise<void> {
  await writeAccount(record.accountId, (store) => store.put(record));
}

/**
 * Removes the cached ledger after access is rejected, keeping only unsent
 * changes so the same account can sync them later. Pass the open workspace's
 * queue when there is one; an empty queue never overrides a stored one.
 */
export async function lockOfflineAccount(
  accountId: string,
  current?: { revision: number; outbox: MutationCommand[] },
): Promise<void> {
  await writeAccount(accountId, (store) => {
    const read = store.get(accountId) as IDBRequest<OfflineAccountRecord | undefined>;
    // Read and write in one transaction so another tab cannot save in between.
    read.onsuccess = () => {
      const unsent = current?.outbox.length ? current : read.result;
      if (!unsent?.outbox.length) {
        store.delete(accountId);
        return;
      }
      store.put({ accountId, revision: unsent.revision, outbox: unsent.outbox, updatedAt: Date.now() } satisfies OfflineAccountRecord);
    };
    return read;
  });
}

/** Deletes everything, including unsent changes. Only for a deliberate sign-out. */
export async function clearOfflineAccount(accountId: string): Promise<void> {
  await writeAccount(accountId, (store) => store.delete(accountId));
}
