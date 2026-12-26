// A shared in-memory ledger for tests that drive the real server functions.
import type { WorkspaceEnvelopeV3 } from "../types";

const LEDGER_PATH = "private/workspace-v3.json";

export function createLedgerFake() {
  const memory = {
    envelope: null as WorkspaceEnvelopeV3 | null,
    etag: "etag-1",
    reads: 0,
    writes: 0,
    /** Everything stored beside the ledger, by path. */
    files: new Map<string, { body: string; uploadedAt: Date }>(),
    failBackups: false,
  };
  class BlobPreconditionFailedError extends Error {}
  const module = {
    BlobPreconditionFailedError,
    get: async (path: string) => {
      if (path !== LEDGER_PATH) {
        const file = memory.files.get(path);
        return file ? { statusCode: 200, stream: new Blob([file.body]).stream(), blob: { etag: "file" } } : null;
      }
      memory.reads += 1;
      return { statusCode: 200, stream: new Blob([JSON.stringify(memory.envelope)]).stream(), blob: { etag: memory.etag } };
    },
    put: async (path: string, body: string, options: { ifMatch?: string }) => {
      if (path !== LEDGER_PATH) {
        if (memory.failBackups) throw new Error("Storage is unavailable.");
        memory.files.set(path, { body, uploadedAt: new Date() });
        return { etag: "file" };
      }
      if (options.ifMatch !== memory.etag) throw new BlobPreconditionFailedError("stale");
      memory.writes += 1;
      memory.envelope = JSON.parse(body) as WorkspaceEnvelopeV3;
      memory.etag = `etag-${memory.writes + 1}`;
      return { etag: memory.etag };
    },
    head: async (path: string) => {
      const file = memory.files.get(path);
      if (!file) throw new Error("Vercel Blob: The requested blob does not exist");
      return { size: file.body.length, contentType: "image/webp" };
    },
    del: async (paths: string | string[]) => { for (const path of [paths].flat()) memory.files.delete(path); },
    list: async ({ prefix }: { prefix: string }) => ({
      blobs: [...memory.files].filter(([path]) => path.startsWith(prefix)).map(([pathname, file]) => ({ pathname, uploadedAt: file.uploadedAt, size: file.body.length })),
      hasMore: false,
    }),
  };
  return { memory, module };
}
