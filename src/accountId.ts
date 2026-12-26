type Claims = Record<string, unknown> | null | undefined;

const isAccountId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,128}$/.test(value);

/**
 * The ID the ledger, receipts, read markers and offline changes are stored under.
 *
 * Someone moved from Clerk's development setup to its live one gets a new Clerk
 * ID, but the session token's `userId` claim carries the ID they had before. The
 * live setup must send that claim: without it a moved person would look like a
 * stranger, so nobody is identified (null) until it is configured.
 */
export function accountIdFrom(claims: Claims, publishableKey: string | undefined): string | null {
  if (isAccountId(claims?.userId)) return claims.userId;
  if (publishableKey?.startsWith("pk_live_")) return null;
  return isAccountId(claims?.sub) ? claims.sub : null;
}
