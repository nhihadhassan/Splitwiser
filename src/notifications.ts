type GetToken = () => Promise<string | null>;

/** Whose notifications this phone shows. */
const KEY = "fairshare-notify";
const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const notifiesHere = (accountId: string) => saved() === accountId && canNotify() && Notification.permission === "granted";
export const canNotify = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function ask<T>(getToken: GetToken, method: "GET" | "POST" | "DELETE", body?: unknown): Promise<T> {
  const token = await getToken();
  const response = await fetch("/api/push", {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && { "Content-Type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const reply = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !reply) throw new Error(reply?.error ?? "Notifications could not be changed.");
  return reply;
}

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
const sameKey = (one: ArrayBuffer | null | undefined, other: Uint8Array) => Boolean(one) && new Uint8Array(one!).join() === other.join();
const subscription = async () => (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ?? null;

async function subscribe(accountId: string, getToken: GetToken): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) throw new Error("Open FairShare once more, then try again.");
  const key = bytes((await ask<{ publicKey: string }>(getToken, "GET")).publicKey);
  let current = await registration.pushManager.getSubscription();
  if (current && !sameKey(current.options.applicationServerKey, key)) {
    await current.unsubscribe();
    current = null;
  }
  current ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await ask(getToken, "POST", current.toJSON());
  localStorage.setItem(KEY, accountId);
}

/** Only from a tap: phones refuse to ask otherwise. */
export async function turnNotificationsOn(accountId: string, getToken: GetToken): Promise<void> {
  if (await Notification.requestPermission() !== "granted") throw new Error("Your phone is blocking notifications for FairShare. You can allow them in your phone's settings.");
  await subscribe(accountId, getToken);
}

/** Works without internet too: the phone stops at once, and our server finds out at the next notice. */
export async function turnNotificationsOff(getToken?: GetToken): Promise<void> {
  if (!saved()) return;
  const current = canNotify() ? await subscription() : null;
  if (current) {
    await current.unsubscribe();
    if (getToken && navigator.onLine) await ask(getToken, "DELETE", { endpoint: current.endpoint }).catch(() => undefined);
  }
  localStorage.removeItem(KEY);
}

/** On opening the app: renews what the phone may have replaced, and stops notices meant for someone else. */
export async function checkNotifications(accountId: string, getToken: GetToken): Promise<void> {
  if (!saved() || !navigator.onLine) return;
  if (saved() !== accountId) return turnNotificationsOff();
  if (notifiesHere(accountId)) await subscribe(accountId, getToken);
}
