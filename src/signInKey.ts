import { isOldAddress } from "./site";

/**
 * Clerk's live keys only work on the site's own domain. The old address can keep
 * its earlier key, so changes still waiting in a browser there can be sent.
 */
export function signInKey(): string | undefined {
  const { NEXT_PUBLIC_OLD_ADDRESS_CLERK_PUBLISHABLE_KEY: oldKey, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, VITE_CLERK_PUBLISHABLE_KEY } = import.meta.env;
  return oldKey && isOldAddress() ? oldKey : (NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? VITE_CLERK_PUBLISHABLE_KEY);
}
