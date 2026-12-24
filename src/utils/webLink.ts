const MAX_LINK = 2_000;

/** A plain web address: nothing that runs code, and no sign-in details hidden in it. */
export function isWebLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_LINK) return false;
  try {
    const { protocol, username, password, hostname } = new URL(value);
    return (protocol === "https:" || protocol === "http:") && !username && !password && hostname.includes(".");
  } catch {
    return false;
  }
}
