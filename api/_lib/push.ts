import { createHash } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import type { WorkspaceEnvelopeV3 } from "../../src/types.js";
import { HttpError } from "./http.js";
import type { Notice } from "./notices.js";
import { pushKeys } from "./pushKeys.js";
import { connectRedis } from "./redis.js";

export interface Device { endpoint: string; keys: { p256dh: string; auth: string } }

const DEVICES_EACH = 6;
const SEND_TIMEOUT_MS = 5_000;
/** The services phones really use. The server never contacts an address someone made up. */
const SERVICES = /^(?:fcm\.googleapis\.com|web\.push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

const key = (name: string) => `push:${process.env.VERCEL_ENV ?? "development"}:${name}`;
const devicesOf = (accountId: string) => key(`account:${accountId}`);
const idOf = (endpoint: string) => createHash("sha256").update(endpoint).digest("base64url");

export function readDevice(value: unknown): Device {
  const { endpoint, keys } = (value ?? {}) as Partial<Device>;
  const isKey = (text: unknown, bytes: number) => typeof text === "string" && /^[\w-]+=*$/.test(text) && Buffer.from(text, "base64url").length === bytes;
  let url: URL | null = null;
  try { url = typeof endpoint === "string" && endpoint.length <= 1_000 ? new URL(endpoint) : null; } catch { /* Refused below. */ }
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || !SERVICES.test(url.hostname) || !isKey(keys?.p256dh, 65) || !isKey(keys?.auth, 16)) {
    throw new HttpError(400, "This phone cannot get notifications.");
  }
  return { endpoint: url.href, keys: { p256dh: keys!.p256dh, auth: keys!.auth } };
}

function store() {
  const redis = connectRedis();
  if (!redis) throw new HttpError(503, "Notifications are not available right now.");
  return redis;
}

/** A phone belongs to whoever signed in on it last. */
export async function addDevice(accountId: string, device: Device): Promise<void> {
  const redis = store();
  const id = idOf(device.endpoint);
  const earlier = await redis.get<string>(key(`device:${id}`));
  if (earlier && earlier !== accountId) await redis.hdel(devicesOf(earlier), id);
  const known = await redis.hkeys(devicesOf(accountId));
  if (!known.includes(id) && known.length >= DEVICES_EACH) await redis.hdel(devicesOf(accountId), known[0]);
  await Promise.all([redis.set(key(`device:${id}`), accountId), redis.hset(devicesOf(accountId), { [id]: device })]);
}

export async function removeDevice(accountId: string, endpoint: string): Promise<void> {
  const redis = store();
  const id = idOf(endpoint);
  if (await redis.hdel(devicesOf(accountId), id)) await redis.del(key(`device:${id}`));
}

/** After a lost phone: nothing more is sent to any of this person's devices. */
export async function removeAllDevices(accountId: string): Promise<void> {
  await connectRedis({ retry: false })?.del(devicesOf(accountId));
}

async function send(envelope: WorkspaceEnvelopeV3, notice: Notice, once: string): Promise<void> {
  const keys = pushKeys();
  const redis = connectRedis({ retry: false });
  if (!keys || !redis) return;
  const accounts = envelope.accountLinks.filter((link) => link.status === "active" && notice.to.includes(link.personId)).map((link) => link.accountId);
  // A phone that got no answer sends the same change again.
  if (!accounts.length || await redis.set(key(`sent:${once}`), 1, { nx: true, ex: 86_400 }) === null) return;
  const { to: _to, ...shown } = notice;
  // Loaded only here, so trouble in it can never stop the ledger from opening or saving.
  const { sendNotification } = await import("web-push");
  await Promise.all(accounts.map(async (accountId) => {
    const devices = await redis.hgetall<Record<string, Device>>(devicesOf(accountId));
    await Promise.all(Object.entries(devices ?? {}).map(async ([id, device]) => {
      try {
        await sendNotification(device, JSON.stringify(shown), {
          vapidDetails: { subject: process.env.SPLITWISER_APP_URL?.trim() || "https://fairshare.nhihadhassan.ca", ...keys },
          TTL: 86_400,
          timeout: SEND_TIMEOUT_MS,
        });
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        // The app was removed from that phone, or notifications were turned off there.
        if (status === 404 || status === 410) await Promise.all([redis.hdel(devicesOf(accountId), id), redis.del(key(`device:${id}`))]);
        else console.warn("A notification could not be sent.", status ?? "no answer");
      }
    }));
  }));
}

/** Runs after the answer has gone out. Saving never waits for this and never fails because of it. */
export function notifyLater(envelope: WorkspaceEnvelopeV3, notice: Notice | null, once: string): void {
  if (!notice || !pushKeys()) return;
  waitUntil(send(envelope, notice, once).catch(() => console.warn("Notifications could not be sent.")));
}
