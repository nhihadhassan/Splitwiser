/** Which pieces of the map to keep on the phone, and where they are kept. */
export interface Spot { lat: number; lng: number }

const HOST = "https://tiles.openfreemap.org";
export const MAP_CACHE = "trip-map-";
export const MAP_CODE_CACHE = `${MAP_CACHE}code`;
/** A few dozen megabytes at most, and polite to a free service. */
const MOST_TILES = 900;
const DEEPEST = 14;
/** Streets close to each place, main roads further out. */
const REACH_KM = (zoom: number) => (zoom === 14 ? 3 : zoom === 13 ? 5 : zoom === 12 ? 10 : zoom === 11 ? 20 : 40);

export const styleUrl = (dark: boolean) => `${HOST}/styles/${dark ? "dark" : "liberty"}`;

function tileAt({ lat, lng }: Spot, zoom: number): [number, number] {
  const size = 2 ** zoom;
  const angle = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  const clamp = (value: number) => Math.max(0, Math.min(size - 1, Math.floor(value)));
  return [clamp(((lng + 180) / 360) * size), clamp(((1 - Math.asinh(Math.tan(angle)) / Math.PI) / 2) * size)];
}

/** Every "z/x/y" around the places, widest view first. Detail is dropped first when there is too much. */
export function tilesAround(spots: Spot[], most = MOST_TILES): string[] {
  const kept = new Set<string>();
  for (let zoom = 0; zoom <= DEEPEST; zoom += 1) {
    const level = new Set<string>();
    for (const { lat, lng } of spots) {
      const up = REACH_KM(zoom) / 111;
      const across = up / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
      const [left, top] = tileAt({ lat: lat + up, lng: lng - across }, zoom);
      const [right, bottom] = tileAt({ lat: lat - up, lng: lng + across }, zoom);
      for (let x = left; x <= right; x += 1) for (let y = top; y <= bottom; y += 1) level.add(`${zoom}/${x}/${y}`);
    }
    if (kept.size + level.size > most) break;
    level.forEach((tile) => kept.add(tile));
  }
  return [...kept];
}

/** The map is republished every week under a new name. A saved piece answers for all of them. */
export const keptAs = (url: string) => url.replace(/(\/planet\/)[^/]+(\/\d+\/\d+\/\d+\.pbf)$/, "$1kept$2");

const FONTS = ["Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"];
/** Western letters, accents, and dashes. */
const LETTERS = ["0-255", "256-511", "8192-8447"];

export function filesFor(spots: Spot[], tileTemplate: string, sprite: string): string[] {
  const tiles = tilesAround(spots);
  return [
    ...FONTS.flatMap((font) => LETTERS.map((range) => `${HOST}/fonts/${encodeURIComponent(font)}/${range}.pbf`)),
    ...["", "@2x"].flatMap((size) => [`${sprite}${size}.json`, `${sprite}${size}.png`]),
    ...tiles.filter((tile) => Number(tile.split("/")[0]) <= 6).map((tile) => `${HOST}/natural_earth/ne2sr/${tile}.png`),
    ...tiles.map((tile) => tileTemplate.replace("{z}/{x}/{y}", tile)),
  ];
}

const listKey = "fairshare-saved-maps";
export interface SavedArea { bytes: number; spots: string }
export const spotsKey = (spots: Spot[]) => spots.map(({ lat, lng }) => `${lat.toFixed(2)},${lng.toFixed(2)}`).sort().join(" ");

export function savedAreas(): Record<string, SavedArea> {
  try { return JSON.parse(localStorage.getItem(listKey) ?? "{}") as Record<string, SavedArea>; } catch { return {}; }
}

function noteArea(groupId: string, area: SavedArea | null) {
  const { [groupId]: _old, ...rest } = savedAreas();
  localStorage.setItem(listKey, JSON.stringify(area ? { ...rest, [groupId]: area } : rest));
}

export async function saveArea(groupId: string, spots: Spot[], onProgress: (share: number) => void, signal: AbortSignal): Promise<SavedArea> {
  const cache = await caches.open(MAP_CACHE + groupId);
  let bytes = 0;
  const keep = async (url: string) => {
    const kept = await cache.match(keptAs(url));
    if (kept && url.endsWith(".pbf")) { bytes += Number(kept.headers.get("x-size") ?? 0); return kept; }
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`The map answered ${response.status}.`);
    const body = await response.arrayBuffer();
    bytes += body.byteLength;
    const copy = () => new Response(body, { headers: { "Content-Type": response.headers.get("Content-Type") ?? "", "x-size": String(body.byteLength) } });
    await cache.put(keptAs(url), copy());
    return copy();
  };
  const [style] = await Promise.all([false, true].map((dark) => keep(styleUrl(dark)).then((response) => response.json() as Promise<{ sprite: string; sources: { openmaptiles: { url: string } } }>)));
  const { tiles } = await (await keep(style.sources.openmaptiles.url)).json() as { tiles: string[] };
  const files = filesFor(spots, tiles[0], style.sprite);
  let done = 0;
  const waiting = [...files];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let url = waiting.shift(); url; url = waiting.shift()) {
      await keep(url);
      done += 1;
      onProgress(done / files.length);
    }
  }));
  const area = { bytes, spots: spotsKey(spots) };
  noteArea(groupId, area);
  return area;
}

export async function removeArea(groupId: string): Promise<void> {
  await caches.delete(MAP_CACHE + groupId);
  noteArea(groupId, null);
}

/** On signing out: where a trip goes is nobody else's business. */
export async function removeAllAreas(): Promise<void> {
  if (typeof caches === "undefined") return;
  try { localStorage.removeItem(listKey); } catch { /* Nothing was noted. */ }
  await Promise.all((await caches.keys()).filter((name) => name.startsWith(MAP_CACHE)).map((name) => caches.delete(name)));
}

const RADIUS_KM = 6_371;
export function distanceKm(a: Spot, b: Spot): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
export const distanceText = (km: number) => (km < 1 ? `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString("en-US")} km`);
