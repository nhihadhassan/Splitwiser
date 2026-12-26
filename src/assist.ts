import type { PlaceGuess } from "./assistResult";
import type { ParsedReceipt } from "./receiptOcr";

/** Off for everyone until they say yes, on each phone. */
const key = (accountId: string) => `fairshare-google-reading:${accountId}`;

export function mayAskGoogle(accountId: string): boolean {
  try { return localStorage.getItem(key(accountId)) === "yes"; } catch { return false; }
}

export function allowGoogle(accountId: string, on: boolean) {
  try {
    if (on) localStorage.setItem(key(accountId), "yes");
    else localStorage.removeItem(key(accountId));
  } catch {
    // It stays off.
  }
}

type Answers = { receipt: { receipt: ParsedReceipt }; place: { place: PlaceGuess | null } };

export async function askGoogle<Q extends keyof Answers>(question: Q, picture: Blob, getToken: () => Promise<string | null>): Promise<Answers[Q]> {
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("This picture could not be opened."));
    reader.readAsDataURL(picture);
  });
  const token = await getToken();
  const response = await fetch("/api/assist", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ question, image }),
    signal: AbortSignal.timeout(35_000),
  });
  const reply = await response.json().catch(() => null) as (Answers[Q] & { error?: string }) | null;
  if (!response.ok || !reply) throw new Error(reply?.error ?? "Google could not read this picture.");
  return reply;
}
