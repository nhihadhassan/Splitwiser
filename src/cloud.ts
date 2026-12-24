import { accountIdFrom } from "./accountId";
import { signInKey } from "./signInKey";
import { noteServerVersion } from "./appShell";
import type { AuthorizedSnapshot, MutationCommand, RefusalCode } from "./types";

export type TokenProvider = () => Promise<string | null>;

export const COMPRESSED_MUTATION_CONTENT_TYPE = "application/vnd.splitwiser.mutation+gzip";
const COMPRESSION_THRESHOLD_BYTES = 200_000;
const BUSY_RETRIES = 3;

export class CloudSyncError extends Error {
  status: number;
  /** True when the account itself was turned away, rather than one change. */
  accessDenied: boolean;
  /** Absent from servers that predate refusal codes. */
  code?: RefusalCode;

  constructor(message: string, status: number, accessDenied = status === 401, code?: RefusalCode) {
    super(message);
    this.name = "CloudSyncError";
    this.status = status;
    this.accessDenied = accessDenied;
    this.code = code;
  }
}

/**
 * True when the server looked at this change and will not take it as it stands.
 * Anything that might work later (offline, expired session, rate limit, server
 * fault, busy ledger) is not a refusal, and the change stays queued.
 */
export function isRefusal(error: unknown): error is CloudSyncError {
  if (!(error instanceof CloudSyncError) || error.accessDenied || error.code === "busy") return false;
  // A bare 404 is a missing endpoint, not a missing item.
  if (error.status === 404) return Boolean(error.code);
  return [400, 403, 409, 413, 422].includes(error.status);
}

async function responseError(response: Response): Promise<CloudSyncError> {
  const body = (await response.json().catch(() => null)) as { error?: string; code?: RefusalCode } | null;
  const fallback = response.status === 413
    ? "This queued change is too large to save online. It remains safely stored on this device."
    : "Private sync is temporarily unavailable.";
  return new CloudSyncError(body?.error ?? fallback, response.status, response.status === 401, body?.code);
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
    return accountIdFrom(JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>, signInKey());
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

async function requestState(getToken: TokenProvider, query: string, signal?: AbortSignal): Promise<AuthorizedSnapshot | { unchanged: true }> {
  const response = await fetch(`/api/state${query}`, {
    method: "GET",
    headers: await authorizedHeaders(getToken),
    cache: "no-store",
    signal,
  });
  noteServerVersion(response);
  if (!response.ok) {
    const error = await responseError(response);
    // Opening the ledger only answers 403 or 409 when the account has no active link to it.
    error.accessDenied = [401, 403, 409].includes(response.status) && error.code !== "busy";
    throw error;
  }
  return response.json() as Promise<AuthorizedSnapshot | { unchanged: true }>;
}

export function loadAuthorizedState(getToken: TokenProvider, signal?: AbortSignal): Promise<AuthorizedSnapshot> {
  return requestState(getToken, "", signal) as Promise<AuthorizedSnapshot>;
}

/** The ledger if anything was saved after `revision`, or null when nothing was. */
export async function loadNewerState(getToken: TokenProvider, revision: number, signal?: AbortSignal): Promise<AuthorizedSnapshot | null> {
  const answer = await requestState(getToken, `?since=${revision}`, signal);
  return "unchanged" in answer ? null : answer;
}

function pause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

export async function sendMutation(getToken: TokenProvider, command: MutationCommand, signal?: AbortSignal): Promise<AuthorizedSnapshot> {
  const payload = await mutationRequestBody(command);
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch("/api/mutations", {
      method: "POST",
      headers: {
        ...(await authorizedHeaders(getToken)),
        "Content-Type": payload.contentType,
        "X-FairShare-Build": String(__APP_BUILD__),
      },
      body: payload.body,
      signal,
    });
    noteServerVersion(response);
    if (response.ok) return response.json() as Promise<AuthorizedSnapshot>;
    const error = await responseError(response);
    if (error.code !== "busy" || attempt >= BUSY_RETRIES) throw error;
    // Someone else was saving. Wait a moment, unevenly, so two phones part ways.
    await pause(150 * 2 ** attempt + Math.random() * 200, signal);
  }
}
