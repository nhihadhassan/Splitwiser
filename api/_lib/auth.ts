import { createClerkClient } from "@clerk/backend";
import { accountIdFrom } from "../../src/accountId.js";
import { OLD_SITE_URL } from "../../src/site.js";
import { HttpError } from "./http.js";

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new HttpError(503, "Private account access is not configured.");
  return value;
}

function requiredClerkPublishableKey(): string {
  const value = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim()
    ?? process.env.VITE_CLERK_PUBLISHABLE_KEY?.trim();
  if (!value) throw new HttpError(503, "Private account access is not configured.");
  return value;
}

function authorizedParties(request: Request): string[] {
  const requestOrigin = new URL(request.url).origin;
  const configured = process.env.SPLITWISER_CLERK_AUTHORIZED_PARTIES
    ?.split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (process.env.VERCEL_ENV !== "production") {
    // Every deployment-protected Vercel preview receives a unique hostname.
    // Accept only its actual request origin in addition to a configured test origin.
    return [...new Set([...(configured ?? []), requestOrigin])];
  }
  if (configured?.length) return configured;
  if (process.env.VERCEL_ENV === "production") {
    return ["https://fairshare.nhihadhassan.ca", "https://splitwiser-xi.vercel.app"];
  }
  return [requestOrigin];
}

/**
 * The old address may keep its own Clerk keys: live ones don't work there. Its
 * sign-ins are then accepted at that address only, and nowhere else.
 */
function oldAddressKeys(request: Request) {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (host !== new URL(OLD_SITE_URL).host) return null;
  const secretKey = process.env.OLD_ADDRESS_CLERK_SECRET_KEY?.trim();
  const publishableKey = process.env.NEXT_PUBLIC_OLD_ADDRESS_CLERK_PUBLISHABLE_KEY?.trim();
  return secretKey && publishableKey ? { secretKey, publishableKey } : null;
}

/** A publishable key is pk_<env>_<base64 of the Clerk host followed by "$">. */
function issuerOf(publishableKey: string): string {
  return `https://${Buffer.from(publishableKey.split("_")[2] ?? "", "base64").toString().replace(/\$$/, "")}`;
}

export async function requireAccountId(request: Request): Promise<string> {
  const oldKeys = oldAddressKeys(request);
  const keys = oldKeys ?? {
    secretKey: requiredEnvironment("CLERK_SECRET_KEY"),
    publishableKey: requiredClerkPublishableKey(),
  };
  const clerk = createClerkClient(keys);
  const requestState = await clerk.authenticateRequest(request, {
    acceptsToken: "session_token",
    authorizedParties: oldKeys ? [OLD_SITE_URL] : authorizedParties(request),
  });
  if (!requestState.isAuthenticated) throw new HttpError(401, "Sign in is required.");
  const auth = requestState.toAuth();
  if (!auth.userId) throw new HttpError(401, "Sign in is required.");
  // The library remembers signing keys between requests, whichever setup they came
  // from, so it would accept the old address's sign-ins everywhere without this.
  if (auth.sessionClaims.iss !== issuerOf(keys.publishableKey)) throw new HttpError(401, "Sign in is required.");
  const accountId = accountIdFrom(auth.sessionClaims, keys.publishableKey);
  if (!accountId) throw new HttpError(503, "Sign-in is not fully set up.");
  return accountId;
}

export function clerkClient() {
  return createClerkClient({
    secretKey: requiredEnvironment("CLERK_SECRET_KEY"),
    publishableKey: requiredClerkPublishableKey(),
  });
}
