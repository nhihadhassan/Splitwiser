import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isReaderSaved, loadReader, READER_VERSION, readerPaths, saveReader } from "./receiptReader";

const file = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
const installed = (name: string) => (JSON.parse(file(`node_modules/${name}/package.json`).toString()) as { version: string }).version;
afterEach(() => vi.unstubAllGlobals());

function fakeCaches(full = false) {
  const stores = new Map<string, Map<string, Response>>();
  return {
    stores,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (path: string) => store.get(path)?.clone(),
        put: async (path: string, response: Response) => { if (full) throw new Error("QuotaExceededError"); store.set(path, response); },
      };
    },
  };
}

describe("the receipt reader's files", () => {
  it("ships exactly what the installed library expects", () => {
    expect(installed("tesseract.js")).toBe(READER_VERSION);
    const { worker, core } = readerPaths("eng");
    expect(file(`public${worker}`).equals(file("node_modules/tesseract.js/dist/worker.min.js"))).toBe(true);
    for (const path of [core, "/tesseract/tesseract-core-lstm.wasm.js"]) {
      expect(file(`public${path}`).equals(file(`node_modules/tesseract.js-core/${path.split("/").pop()}`))).toBe(true);
    }
    for (const language of ["eng", "por"] as const) {
      expect(existsSync(new URL(`../public${readerPaths(language).language}`, import.meta.url))).toBe(true);
      expect(file(`public${readerPaths(language).language}`).equals(file(`node_modules/@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`))).toBe(true);
    }
  });

  it("is fetched once, then works without internet, and clears an older version", async () => {
    const caches = fakeCaches();
    caches.stores.set("receipt-reader-6.0.0", new Map());
    caches.stores.set("fairshare-1", new Map());
    const fetched = vi.fn(async (path: string) => new Response(path));
    vi.stubGlobal("caches", caches);
    vi.stubGlobal("fetch", fetched);
    expect(await isReaderSaved(["por"])).toBe(false);
    expect(await saveReader(["eng", "por"])).toBe(true);
    expect(fetched).toHaveBeenCalledTimes(4);
    expect([...caches.stores.keys()].sort()).toEqual(["fairshare-1", `receipt-reader-${READER_VERSION}`]);
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    expect(await (await loadReader("por")).language.text()).toBe("/tesseract/por.traineddata.gz");
  });

  it("still reads when nothing can be stored, and explains itself offline", async () => {
    vi.stubGlobal("caches", fakeCaches(true));
    vi.stubGlobal("fetch", async (path: string) => new Response(path));
    expect(await saveReader(["por"])).toBe(false);
    expect(await (await loadReader("por")).worker.text()).toBe("/tesseract/worker.min.js");
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    await expect(loadReader("por")).rejects.toThrow("Connect to the internet once");
  });
});
