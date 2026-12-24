import { Redis } from "@upstash/redis";

/** Null when Redis is not set up, so callers can carry on without it. */
export function connectRedis(options: { retry?: false } = {}): Redis | null {
  const url = process.env.SPLITWISER_UPSTASH_REDIS_REST_URL?.trim()
    ?? process.env.KV_REST_API_URL?.trim();
  const token = process.env.SPLITWISER_UPSTASH_REDIS_REST_TOKEN?.trim()
    ?? process.env.KV_REST_API_TOKEN?.trim();
  if (!url || !token) return null;
  return new Redis({ url, token, enableAutoPipelining: true, ...options });
}
