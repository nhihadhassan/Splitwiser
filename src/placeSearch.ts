/* Finds a place by name with Photon, a free search over OpenStreetMap. The
 * words typed go straight from the phone to that service, only when asked. */

export interface FoundPlace {
  title: string;
  address: string;
  lat: number;
  lng: number;
}

const TIMEOUT_MS = 8_000;
const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 120) : "");

export function readFoundPlaces(body: unknown): FoundPlace[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  return features.flatMap((feature) => {
    const [lng, lat] = (feature?.geometry?.coordinates ?? []) as unknown[];
    const about = (feature?.properties ?? {}) as Record<string, unknown>;
    if (typeof lat !== "number" || typeof lng !== "number" || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return [];
    const street = [text(about.street), text(about.housenumber)].filter(Boolean).join(" ");
    const title = text(about.name) || street;
    if (!title) return [];
    const address = [...new Set([street, text(about.district), text(about.city), text(about.country)])].filter((part) => part && part !== title).join(", ");
    return [{ title, address, lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }];
  });
}

export async function searchPlaces(query: string, near?: { lat: number; lng: number }): Promise<FoundPlace[]> {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const search = new URLSearchParams({ q: query.slice(0, 200), limit: "6", lang: "en" });
    // About 10 km is enough to prefer the right city without saying where anyone sleeps.
    if (near) { search.set("lat", near.lat.toFixed(1)); search.set("lon", near.lng.toFixed(1)); }
    const response = await fetch(`https://photon.komoot.io/api/?${search}`, { signal: abort.signal, referrerPolicy: "no-referrer", credentials: "omit" });
    if (!response.ok) throw new Error("Search is not available.");
    return readFoundPlaces(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}
