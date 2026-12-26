/**
 * The files that read the text on a receipt. They stay on the device after the
 * first use, so a receipt can also be read without internet. The page fetches
 * them itself because not every browser lets the offline worker answer for them.
 */
export type ReaderLanguage = "eng" | "por";

/** Follows the installed tesseract.js version, so an update never mixes old and new files. */
export const READER_VERSION = "7.0.0";
// Not named "fairshare-…": the offline worker clears those when the app updates.
const CACHE_PREFIX = "receipt-reader-";
const CACHE = CACHE_PREFIX + READER_VERSION;

/** A tiny module that only a browser with SIMD accepts. */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

export function readerPaths(language: ReaderLanguage) {
  return {
    worker: "/tesseract/worker.min.js",
    core: `/tesseract/tesseract-core-${WebAssembly.validate(SIMD_PROBE) ? "simd-" : ""}lstm.wasm.js`,
    language: `/tesseract/${language}.traineddata.gz`,
  };
}

/** null where the browser has no such storage; reading then needs internet. */
const openCache = () => (typeof caches === "undefined" ? Promise.resolve(null) : caches.open(CACHE).catch(() => null));

async function readerFile(path: string): Promise<Blob> {
  const cache = await openCache();
  const kept = await cache?.match(path);
  if (kept) return kept.blob();
  let response: Response;
  try {
    response = await fetch(path);
  } catch {
    throw new Error("The receipt reader isn’t on this device yet. Connect to the internet once to get it.");
  }
  if (!response.ok) throw new Error("The receipt reader could not be loaded.");
  await cache?.put(path, response.clone()).catch(() => undefined);
  return response.blob();
}

export async function loadReader(language: ReaderLanguage) {
  const paths = readerPaths(language);
  const [worker, core, model] = await Promise.all([readerFile(paths.worker), readerFile(paths.core), readerFile(paths.language)]);
  return { worker, core, language: model };
}

export async function isReaderSaved(languages: ReaderLanguage[]): Promise<boolean> {
  const cache = await openCache();
  if (!cache) return false;
  const paths = languages.flatMap((language) => Object.values(readerPaths(language)));
  return (await Promise.all(paths.map((path) => cache.match(path)))).every(Boolean);
}

/** Puts the reader on this device. Resolves to whether it is really there. */
export async function saveReader(languages: ReaderLanguage[]): Promise<boolean> {
  for (const language of languages) await loadReader(language);
  if (typeof caches === "undefined") return false;
  for (const name of await caches.keys()) {
    if (name.startsWith(CACHE_PREFIX) && name !== CACHE) await caches.delete(name);
  }
  return isReaderSaved(languages);
}
