/**
 * Asks the phone to check a face, fingerprint or phone passcode before showing the
 * ledger. This keeps someone holding an unlocked phone out of the app. It does not
 * encrypt what is saved, so the phone's own passcode still matters.
 */
const PREFIX = "fairshare-lock:";
const WAIT_MS = 60_000;

const random = () => crypto.getRandomValues(new Uint8Array(32));
const toText = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBytes = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

function savedId(accountId: string): string | null {
  try { return localStorage.getItem(PREFIX + accountId); } catch { return null; }
}

export const isLockOn = (accountId: string) => savedId(accountId) !== null;

export async function canLock(): Promise<boolean> {
  try { return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; }
}

/** Throws when the person cancels or the phone refuses. */
export async function turnLockOn(accountId: string): Promise<void> {
  const made = await navigator.credentials.create({
    publicKey: {
      challenge: random(),
      rp: { name: "FairShare" },
      // Nothing that identifies the person: this never leaves the phone.
      user: { id: random(), name: "FairShare app lock", displayName: "FairShare app lock" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "discouraged" },
      timeout: WAIT_MS,
    },
  }) as PublicKeyCredential | null;
  if (!made) throw new Error("The phone did not finish.");
  localStorage.setItem(PREFIX + accountId, toText(made.rawId));
}

/** True only when the phone itself says it checked the person, not just that someone touched it. */
export async function unlock(accountId: string): Promise<boolean> {
  const id = savedId(accountId);
  if (!id) return true;
  try {
    const answer = await navigator.credentials.get({
      publicKey: { challenge: random(), allowCredentials: [{ type: "public-key", id: toBytes(id), transports: ["internal"] }], userVerification: "required", timeout: WAIT_MS },
    }) as PublicKeyCredential | null;
    if (!answer) return false;
    const flags = new Uint8Array((answer.response as AuthenticatorAssertionResponse).authenticatorData)[32];
    return (flags & 0x04) !== 0;
  } catch {
    return false;
  }
}

export function turnLockOff(accountId: string) {
  try { localStorage.removeItem(PREFIX + accountId); } catch { /* Nothing was saved. */ }
}
