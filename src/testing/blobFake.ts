// A shared in-memory ledger for tests that drive the real server functions.
import type { WorkspaceEnvelopeV3 } from "../types";

export function createLedgerFake() {
  const memory = {
    envelope: null as WorkspaceEnvelopeV3 | null,
    etag: "etag-1",
    reads: 0,
    writes: 0,
  };
  class BlobPreconditionFailedError extends Error {}
  const module = {
    BlobPreconditionFailedError,
    get: async () => {
      memory.reads += 1;
      return { statusCode: 200, stream: new Blob([JSON.stringify(memory.envelope)]).stream(), blob: { etag: memory.etag } };
    },
    put: async (_path: string, body: string, options: { ifMatch?: string }) => {
      if (options.ifMatch !== memory.etag) throw new BlobPreconditionFailedError("stale");
      memory.writes += 1;
      memory.envelope = JSON.parse(body) as WorkspaceEnvelopeV3;
      memory.etag = `etag-${memory.writes + 1}`;
      return { etag: memory.etag };
    },
    head: async () => { throw new Error("Vercel Blob: The requested blob does not exist"); },
    del: async () => undefined,
  };
  return { memory, module };
}
