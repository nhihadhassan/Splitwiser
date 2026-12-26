import { placeFrom, receiptFrom } from "../src/assistResult.js";
import { readerAccess } from "./_lib/access.js";
import { requireAccountId } from "./_lib/auth.js";
import { askGemini, assistKey } from "./_lib/gemini.js";
import { errorResponse, HttpError, json, methodNotAllowed, readJson } from "./_lib/http.js";
import { connectRedis } from "./_lib/redis.js";

export const config = { maxDuration: 30 };

const DAILY = { person: 40, everyone: 150 };
const DAY_SECONDS = 2 * 24 * 60 * 60;

/** Counted before asking. Without the counter nothing is sent, so a mistake can never run up a bill. */
async function spend(accountId: string) {
  const redis = connectRedis({ retry: false });
  const day = new Date().toISOString().slice(0, 10);
  const keys = [accountId, "everyone"].map((who) => `assist:${process.env.VERCEL_ENV ?? "development"}:${day}:${who}`);
  let counts: number[];
  try {
    if (!redis) throw new Error("Redis is not set up.");
    counts = await Promise.all(keys.map((key) => redis.incr(key)));
    await Promise.all(keys.map((key) => redis.expire(key, DAY_SECONDS)));
  } catch {
    throw new HttpError(503, "Reading with Google is not available right now.");
  }
  if (counts[0] > DAILY.person || counts[1] > DAILY.everyone) throw new HttpError(429, "That is enough pictures for Google today.");
}

/** Goes by the first bytes, not by what the sender calls it. */
function pictureType(bytes: Buffer): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : null;
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    try {
      const accountId = await requireAccountId(request);
      if (!assistKey()) throw new HttpError(503, "Reading with Google is not set up.");
      const body = await readJson<{ question?: unknown; image?: unknown } | null>(request, 1_500_000);
      const question = body?.question;
      if (question !== "receipt" && question !== "place") throw new HttpError(400, "Choose what to read.");
      const bytes = Buffer.from(typeof body?.image === "string" ? body.image : "", "base64");
      const mimeType = pictureType(bytes);
      if (!mimeType || bytes.byteLength > 1_000_000) throw new HttpError(400, "Send a JPEG or WebP picture no larger than 1 MB.");
      // Only people in the shared ledger, never just anyone who can sign in.
      await readerAccess(accountId);
      await spend(accountId);
      const said = await askGemini(question, { mimeType, data: bytes.toString("base64") });
      return json(question === "receipt" ? { receipt: receiptFrom(said) } : { place: placeFrom(said) });
    } catch (error) {
      return errorResponse(error, "The picture could not be read.");
    }
  },
};
