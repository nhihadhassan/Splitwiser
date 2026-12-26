import { isWebLink } from "./utils/webLink.js";

/** The 44 digits on every Brazilian till receipt end in a check digit. */
function isFiscalKey(key: string): boolean {
  if (!/^\d{44}$/.test(key) || key.slice(20, 22) !== "65") return false;
  let sum = 0;
  for (let index = 42, weight = 2; index >= 0; index -= 1, weight = weight === 9 ? 2 : weight + 1) sum += Number(key[index]) * weight;
  const digit = 11 - (sum % 11);
  return Number(key[43]) === (digit > 9 ? 0 : digit);
}

/** Only a government page about one real receipt. Any other code on the paper is ignored. */
export function isFiscalLink(value: unknown): value is string {
  if (!isWebLink(value)) return false;
  const { hostname, port, search } = new URL(value);
  if (port || !hostname.endsWith(".gov.br")) return false;
  const { p, chNFe } = Object.fromEntries(new URLSearchParams(search));
  return isFiscalKey((p ?? chNFe ?? "").split("|")[0]);
}

/** Reads the square code on a Brazilian receipt. The picture stays on the phone. */
export async function fiscalLinkIn(picture: Blob): Promise<string | null> {
  const [{ default: readCode }, bitmap] = await Promise.all([import("jsqr"), createImageBitmap(picture)]);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const text = readCode(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data.trim();
  return isFiscalLink(text) ? text : null;
}
