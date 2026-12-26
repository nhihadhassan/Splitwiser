import { afterEach, describe, expect, it, vi } from "vitest";
import { distanceKm, distanceText, filesFor, keptAs, removeAllAreas, saveArea, savedAreas, tilesAround } from "./mapArea";

const SPOT = { lat: 10, lng: 20 };

describe("the part of the map to keep", () => {
  it("covers the place at every zoom, down to the streets", () => {
    const tiles = tilesAround([SPOT]);
    expect(tiles).toContain("0/0/0");
    expect(tiles).toContain("14/9102/7735");
    expect(new Set(tiles.map((tile) => tile.split("/")[0])).size).toBe(15);
    expect(tiles.length).toBeLessThan(200);
  });

  it("drops detail, never the overview, when places are far apart", () => {
    const tiles = tilesAround(Array.from({ length: 60 }, (_, index) => ({ lat: index - 30, lng: index * 5 - 150 })));
    expect(tiles.length).toBeLessThanOrEqual(900);
    expect(tiles).toContain("0/0/0");
  });

  it("stays on the globe at its edges", () => {
    for (const spot of [{ lat: 90, lng: 180 }, { lat: -90, lng: -180 }]) {
      for (const [z, x, y] of tilesAround([spot]).map((tile) => tile.split("/").map(Number))) {
        expect(x >= 0 && x < 2 ** z && y >= 0 && y < 2 ** z).toBe(true);
      }
    }
  });

  it("finds a saved piece after the map is republished", () => {
    const [monday, sunday] = ["20300101_a", "20300107_b"].map((name) => filesFor([SPOT], `https://tiles.openfreemap.org/planet/${name}/{z}/{x}/{y}.pbf`, "https://tiles.openfreemap.org/sprites/a/ofm").map(keptAs));
    expect(monday).toEqual(sunday);
  });
});

describe("saving it", () => {
  afterEach(() => vi.unstubAllGlobals());

  function phone(answer: (url: string) => Response) {
    const stores = new Map<string, Map<string, Response>>();
    const open = async (name: string) => {
      const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
      return { match: async (url: string) => store.get(url)?.clone(), put: async (url: string, response: Response) => { store.set(url, response); } };
    };
    const notes = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => notes.get(key) ?? null, setItem: (key: string, value: string) => { notes.set(key, value); }, removeItem: (key: string) => { notes.delete(key); } });
    vi.stubGlobal("caches", { open, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name) });
    const fetch = vi.fn(async (url: string) => answer(url));
    vi.stubGlobal("fetch", fetch);
    return { stores, fetch };
  }
  const maps = (url: string) => url.includes("/styles/") ? Response.json({ sprite: "https://tiles.openfreemap.org/sprites/a/ofm", sources: { openmaptiles: { url: "https://tiles.openfreemap.org/planet" } } })
    : url.endsWith("/planet") ? Response.json({ tiles: ["https://tiles.openfreemap.org/planet/week/{z}/{x}/{y}.pbf"] }) : new Response("1234");

  it("picks up where it stopped and is only called saved once complete", async () => {
    let left = 40;
    const { fetch } = phone((url) => (left-- > 0 ? maps(url) : new Response("", { status: 503 })));
    await expect(saveArea("trip", [SPOT], () => undefined, new AbortController().signal)).rejects.toThrow("503");
    expect(savedAreas()).toEqual({});
    const first = fetch.mock.calls.length;
    left = Infinity;
    const seen: number[] = [];
    await saveArea("trip", [SPOT], (share) => seen.push(share), new AbortController().signal);
    expect(seen[seen.length - 1]).toBe(1);
    expect(savedAreas().trip.bytes).toBeGreaterThan(0);
    expect(fetch.mock.calls.length - first).toBeLessThan(seen.length);
  });

  it("leaves nothing about the trip behind after signing out", async () => {
    const { stores } = phone(maps);
    await saveArea("trip", [SPOT], () => undefined, new AbortController().signal);
    stores.set("fairshare-1", new Map());
    await removeAllAreas();
    expect([...stores.keys()]).toEqual(["fairshare-1"]);
    expect(savedAreas()).toEqual({});
  });
});

it("tells distances plainly", () => {
  expect(distanceKm(SPOT, { lat: 11, lng: 20 })).toBeCloseTo(111.2, 0);
  expect([0.01, 0.42, 3.21, 1_234.4].map(distanceText)).toEqual(["50 m", "400 m", "3.2 km", "1,234 km"]);
});
