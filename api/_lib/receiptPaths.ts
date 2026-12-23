/** Only receipt images may be served or removed, never other private files. */
export function isReceiptPath(path: string): boolean {
  return /^private\/receipts\/[^/]+\/[A-Za-z0-9_-]{8,128}$/.test(path);
}
