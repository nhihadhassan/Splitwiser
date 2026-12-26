import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

/** Files outside the bundle that the installed app also needs. */
const STATIC_FILES = ["/", "/manifest.webmanifest", "/favicon.svg", "/favicon-32x32.png", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"];

/** Turns the rewrites in vercel.json into one test for "this address is a page of the app". */
export function pagePattern(sources: string[]): RegExp {
  const pages = sources.map((source) => source.replace(/\/:\w+\*$/, "/.*").replace(/:\w+/g, "[^/]+"));
  return new RegExp(`^(?:/|${pages.join("|")})$`);
}

export type Look = "postcard" | "ledger";

/** Typefaces only the other design uses. */
const OTHER_FONTS: Record<Look, RegExp> = { postcard: /\/(?:geist|source-serif)[^/]*\.woff2$/, ledger: /\/(?:onest|unbounded)[^/]*\.woff2$/ };

/** The map only works with internet, so its 400 KB are fetched when someone opens it. */
const MAP = /\/(?:PlacesMap|maplibre)[^/]*$/;

export function filesToKeep(bundled: string[], look: Look): string[] {
  return [...STATIC_FILES, ...bundled.filter((name) => /^assets\/.+\.(?:js|css|woff2)$/.test(name) && !MAP.test(name) && !OTHER_FONTS[look].test(name)).map((name) => `/${name}`).sort()];
}

export function workerSource(options: { build: number; files: string[]; pages: RegExp }): string {
  return readFileSync(new URL("./worker.js", import.meta.url), "utf8")
    .replace("__BUILD__", () => String(options.build))
    .replace("__FILES__", () => JSON.stringify(options.files))
    .replace("__PAGES__", () => String(options.pages));
}

/** Writes /sw.js after a build: the offline worker, or the one that removes it. */
export function offlineApp({ build, enabled, look }: { build: number; enabled: boolean; look: Look }): Plugin {
  return {
    name: "offline-app",
    apply: "build",
    writeBundle({ dir }, bundle) {
      const { rewrites } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")) as { rewrites: { source: string }[] };
      writeFileSync(resolve(dir!, "sw.js"), enabled
        ? workerSource({ build, files: filesToKeep(Object.keys(bundle), look), pages: pagePattern(rewrites.map((rewrite) => rewrite.source)) })
        : readFileSync(new URL("./remove-worker.js", import.meta.url), "utf8"));
    },
  };
}
