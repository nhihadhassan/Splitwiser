import type { AuthorizedSnapshot, MutationCommand } from "./types";

export type TokenProvider = () => Promise<string | null>;

export const COMPRESSED_MUTATION_CONTENT_TYPE = "application/vnd.splitwiser.mutation+gzip";
const COMPRESSION_THRESHOLD_BYTES = 200_000;

export class CloudSyncError extends Error {
  status: number;
  /** True when the account itself was turned away, rather than one change. */
  accessDenied: boolean;

  constructor(message: string, status: number, accessDenied = status === 401) {
    super(message);
    this.name = "CloudSyncError";
    this.status = status;
    this.accessDenied = accessDenied;
  }
}

async function responseError(response: Response): Promise<CloudSyncError> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  const fallback = response.status === 413
    ? "This queued change is too large to save online. It remains safely stored on this device."
    : "Private sync is temporarily unavailable.";
  return new CloudSyncError(body?.error ?? fallback, response.status);
}

export async function mutationRequestBody(command: MutationCommand): Promise<{ body: BodyInit; contentType: string }> {
  const json = JSON.stringify(command);
  if (new TextEncoder().encode(json).byteLength < COMPRESSION_THRESHOLD_BYTES || typeof CompressionStream === "undefined") {
    return { body: json, contentType: "application/json" };
  }
  const compressed = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
  return { body: await new Response(compressed).blob(), contentType: COMPRESSED_MUTATION_CONTENT_TYPE };
}

function tokenAccountId(token: string): string | null {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(payload), (character) => character.charCodeAt(0));
    const { sub } = JSON.parse(new TextDecoder().decode(bytes)) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}

/**
 * The sign-in library always returns the token of whoever is signed in now.
 * Refuse it if that is no longer this workspace's account, so a queued change
 * can never be sent as someone else during an account switch.
 */
export function tokenProviderFor(accountId: string, getToken: TokenProvider): TokenProvider {
  return async () => {
    const token = await getToken();
    if (token && tokenAccountId(token) !== accountId) throw new Error("The signed-in account changed. Open the workspace again to continue.");
    return token;
  };
}

async function authorizedHeaders(getToken: TokenProvider): Promise<HeadersInit> {
  const token = await getToken();
  if (!token) throw new Error("Could not connect to your sign-in session.");
  return { Authorization: `Bearer ${token}` };
}

export async function loadAuthorizedState(getToken: TokenProvider, signal?: AbortSignal): Promise<AuthorizedSnapshot> {
  const response = await fetch("/api/state", {
    method: "GET",
    headers: await authorizedHeaders(getToken),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    const error = await responseError(response);
    // Opening the ledger only answers 403 or 409 when the account has no active link to it.
    error.accessDenied = [401, 403, 409].includes(response.status);
    throw error;
  }
  return response.json() as Promise<AuthorizedSnapshot>;
}

export async function sendMutation(getToken: TokenProvider, command: MutationCommand, signal?: AbortSignal): Promise<AuthorizedSnapshot> {
  const payload = await mutationRequestBody(command);
  const response = await fetch("/api/mutations", {
    method: "POST",
    headers: {
      ...(await authorizedHeaders(getToken)),
      "Content-Type": payload.contentType,
    },
    body: payload.body,
    signal,
  });
  if (!response.ok) throw await responseError(response);
  return response.json() as Promise<AuthorizedSnapshot>;
}
