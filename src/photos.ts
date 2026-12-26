import type { AppState, MutationCommand, ReceiptAttachment } from "./types";

/**
 * Receipt photos kept on this device until the server has them. They have a
 * database of their own: a window still running an older version could not open
 * the ledger's database if its layout changed.
 */
const DATABASE_NAME = "fairshare-photos";
const STORE_NAME = "waiting";

export interface WaitingPhoto {
  /** Same as `receipt.id`. */
  id: string;
  accountId: string;
  expenseId: string;
  receipt: ReceiptAttachment;
  /** The receipt this one takes the place of. */
  replaces?: string;
  /** Plain bytes, because some versions of Safari lose stored Blobs. */
  bytes: ArrayBuffer;
  /** Uploaded, and its "attach" change has been queued. */
  queued?: boolean;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE_NAME, { keyPath: "id" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Photo storage could not be opened."));
  });
}

async function withStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = operation(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("Photo storage request failed."));
    });
  } finally {
    database.close();
  }
}

const allPhotos = () => withStore<WaitingPhoto[]>("readonly", (store) => store.getAll());

export async function loadPhotos(accountId: string): Promise<WaitingPhoto[]> {
  return (await allPhotos()).filter((photo) => photo.accountId === accountId);
}

export async function countPhotos(accountId?: string): Promise<number> {
  return (accountId ? await loadPhotos(accountId) : await allPhotos()).filter((photo) => !photo.queued).length;
}

export async function savePhoto(photo: WaitingPhoto): Promise<void> {
  await withStore("readwrite", (store) => store.put(photo));
}

/** Leaves a photo alone if it was removed in the meantime. */
export async function markQueued(id: string): Promise<void> {
  await withStore("readwrite", (store) => {
    const read = store.get(id) as IDBRequest<WaitingPhoto | undefined>;
    read.onsuccess = () => { if (read.result) store.put({ ...read.result, queued: true }); };
    return read;
  });
}

export async function removePhotos(ids: string[]): Promise<void> {
  for (const id of ids) await withStore("readwrite", (store) => store.delete(id));
}

export async function clearPhotos(accountId: string): Promise<void> {
  await removePhotos((await loadPhotos(accountId)).map((photo) => photo.id));
}

/** The photo someone else put on this cost while this one was waiting. */
export function photoInTheWay(photo: WaitingPhoto, state: AppState): ReceiptAttachment | undefined {
  const present = state.expenses.find((expense) => expense.id === photo.expenseId)?.receipt;
  return present && present.id !== photo.id && present.id !== photo.replaces && present.createdBy !== photo.receipt.createdBy ? present : undefined;
}

export const photoBlob = (photo: WaitingPhoto) => new Blob([photo.bytes], { type: photo.receipt.mimeType });

/**
 * What to do with a photo, given the ledger and every change still on this device.
 * missing: its cost is nowhere to be found, which can also mean this window is behind.
 */
export function photoStep(photo: WaitingPhoto, state: AppState, commands: MutationCommand[]): "send" | "wait" | "done" | "missing" {
  const attaching = commands.some(({ mutation }) => mutation.type === "attachReceipt" && mutation.receipt.id === photo.id);
  if (attaching) return "wait";
  // Its change was either applied or given up on.
  if (photo.queued) return "done";
  const adding = commands.some(({ mutation }) => mutation.type === "addExpense" && mutation.expense.id === photo.expenseId);
  if (adding) return "wait";
  const expense = state.expenses.find((item) => item.id === photo.expenseId);
  if (!expense) return "missing";
  return expense.receipt?.id === photo.id ? "done" : "send";
}
