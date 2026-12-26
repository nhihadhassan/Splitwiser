import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { filesToKeep, pagePattern, workerSource } from "../pwa/plugin";
import { PRODUCT_ROUTE_PATHS } from "./routing";

const ORIGIN = "https://app.example";
const { rewrites } = JSON.parse(readFileSync("vercel.json", "utf8")) as { rewrites: { source: string }[] };
const pages = pagePattern(rewrites.map((rewrite) => rewrite.source));

/** A browser's saved copies, shared by every worker of one site. */
function device() {
  const stores = new Map<string, Map<string, Response>>();
  const pathOf = (key: string | Request) => typeof key === "string" ? key : new URL(key.url).pathname;
  const open = async (name: string) => {
    const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
    return {
      put: async (key: string, response: Response) => { store.set(key, response.clone()); },
      match: async (key: string | Request) => store.get(pathOf(key))?.clone(),
    };
  };
  return {
    stores,
    caches: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      match: async (key: string | Request) => [...stores.values()].find((store) => store.has(pathOf(key)))?.get(pathOf(key))?.clone(),
    },
  };
}

/** Runs one build's worker against a site that serves `files`. */
function run(source: string, phone: ReturnType<typeof device>, site: { files: Record<string, string>; online: boolean }) {
  const handlers = new Map<string, (event: unknown) => void>();
  const fetched: string[] = [];
  const skipWaiting = vi.fn(async () => undefined);
  const unregister = vi.fn(async () => true);
  const self = { location: { origin: ORIGIN }, skipWaiting, registration: { unregister }, addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler) };
  const fetch = async (request: Request) => {
    const { pathname } = new URL(request.url);
    fetched.push(pathname);
    if (!site.online) throw new TypeError("offline");
    return pathname in site.files ? new Response(site.files[pathname]) : new Response("missing", { status: 404 });
  };
  const LocalRequest = class extends Request { constructor(path: string, init?: RequestInit) { super(new URL(path, ORIGIN), init); } };
  new Function("self", "caches", "fetch", "Request", source)(self, phone.caches, fetch, LocalRequest);
  const emit = async (name: string, extra = {}) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(name)?.({ waitUntil: (value: Promise<unknown>) => { work = value; }, ...extra });
    await work;
  };
  /** What the worker answers, or null when it leaves the request alone. */
  const ask = async (url: string, { mode = "no-cors", method = "GET" } = {}) => {
    let answer: Promise<Response> | null = null;
    handlers.get("fetch")?.({ request: { url: new URL(url, ORIGIN).href, method, mode }, respondWith: (value: Promise<Response>) => { answer = value; } });
    return answer ? (await (answer as Promise<Response>)).text() : null;
  };
  return { emit, ask, fetched, skipWaiting, unregister };
}

const bundle = (name: string) => [`assets/index-${name}.js`, "assets/shared-1.js", "assets/onest-1.woff2", "assets/geist-1.woff2", "assets/photo-1.png"];
const worker = (build: number, name = String(build)) => workerSource({ build, pages, files: filesToKeep(bundle(name), "postcard") });
const siteFor = (name: string) => ({
  online: true,
  files: Object.fromEntries([...filesToKeep(bundle(name), "postcard").map((path) => [path, `${path} of ${name}`]), ["/", `<script src="/assets/index-${name}.js"></script> page ${name}`]]),
});

describe("typefaces", () => {
  it("keeps only the ones the chosen design uses", () => {
    const fonts = (look: "postcard" | "ledger") => filesToKeep(["assets/onest-latin-1.woff2", "assets/unbounded-latin-1.woff2", "assets/geist-latin-1.woff2", "assets/source-serif-4-latin-1.woff2"], look).filter((file) => file.endsWith(".woff2"));
    expect(fonts("postcard")).toEqual(["/assets/onest-latin-1.woff2", "/assets/unbounded-latin-1.woff2"]);
    expect(fonts("ledger")).toEqual(["/assets/geist-latin-1.woff2", "/assets/source-serif-4-latin-1.woff2"]);
  });
});

it("leaves the map out of the saved files, because it needs internet anyway", () => {
  const files = filesToKeep(["assets/PlacesMap-1.js", "assets/PlacesMap-1.css", "assets/maplibre-gl-worker-1.js", "assets/PlacesView-1.js"], "postcard");
  expect(files.filter((file) => file.startsWith("/assets/"))).toEqual(["/assets/PlacesView-1.js"]);
});

describe("the offline worker", () => {
  it("opens every page of the app without internet, and nothing else", async () => {
    const site = siteFor("1");
    const app = run(worker(1), device(), site);
    await app.emit("install");
    await app.emit("activate");
    site.online = false;
    for (const path of [...PRODUCT_ROUTE_PATHS.map((route) => route.replace(/:\w+/, "group-1")), "/join", "/join/sso-callback", "/groups/a?tab=chat"]) {
      expect(await app.ask(path, { mode: "navigate" }), path).toContain("page 1");
    }
    expect(await app.ask("/assets/shared-1.js")).toContain("shared-1.js");
    expect(await app.ask("/assets/onest-1.woff2")).toContain("onest");
    for (const path of ["/privacy.html", "/terms.html", "/nowhere", "/groups/a/b", "/sw.js"]) {
      expect(await app.ask(path, { mode: "navigate" }), path).toBeNull();
    }
  });

  it("never answers for the ledger, sign-in, or anything that changes data", async () => {
    const site = siteFor("1");
    const phone = device();
    const app = run(worker(1), phone, site);
    await app.emit("install");
    expect(await app.ask("/api/state")).toBeNull();
    expect(await app.ask("/api/receipts/one", { mode: "navigate" })).toBeNull();
    expect(await app.ask("https://sign-in.example/v1/client")).toBeNull();
    expect(await app.ask("https://sign-in.example/assets/shared-1.js")).toBeNull();
    expect(await app.ask("/", { mode: "navigate", method: "POST" })).toBeNull();
    // An invitation's ticket is never part of what is saved.
    await app.ask("/join?__clerk_ticket=secret", { mode: "navigate" });
    expect([...phone.stores.get("fairshare-1")!.keys()].join()).not.toMatch(/ticket|api/);
  });

  it("keeps showing the open version until an update is chosen", async () => {
    const phone = device();
    const old = run(worker(1), phone, siteFor("1"));
    await old.emit("install");
    await old.emit("activate");
    const next = run(worker(2), phone, siteFor("2"));
    await next.emit("install");
    expect(next.skipWaiting).not.toHaveBeenCalled();
    expect(await old.ask("/", { mode: "navigate" })).toContain("page 1");
    // Files with the same name were already on the phone.
    expect(next.fetched).toContain("/assets/index-2.js");
    expect(next.fetched).not.toContain("/assets/shared-1.js");

    await next.emit("message", { data: "anything else" });
    expect(next.skipWaiting).not.toHaveBeenCalled();
    await next.emit("message", { data: "update" });
    expect(next.skipWaiting).toHaveBeenCalledOnce();
    await next.emit("activate");
    expect(await next.ask("/", { mode: "navigate" })).toContain("page 2");
    // A window still on the old version can open the rest of its pages.
    expect(await next.ask("/assets/index-1.js")).toContain("of 1");
  });

  it("keeps one earlier version and removes older ones", async () => {
    const phone = device();
    for (const build of [8, 9, 10, 11]) {
      const app = run(worker(build), phone, siteFor(String(build)));
      await app.emit("install");
      await app.emit("activate");
    }
    expect([...phone.stores.keys()].sort()).toEqual(["fairshare-10", "fairshare-11"]);
  });

  it.each([
    ["a file is missing", (site: ReturnType<typeof siteFor>) => { delete site.files["/assets/index-2.js"]; }],
    ["the page belongs to another build", (site: ReturnType<typeof siteFor>) => { site.files["/"] = '<script src="/assets/index-3.js"></script>'; }],
  ])("keeps the working version when %s", async (_, damage) => {
    const phone = device();
    const old = run(worker(1), phone, siteFor("1"));
    await old.emit("install");
    const site = siteFor("2");
    damage(site);
    await expect(run(worker(2), phone, site).emit("install")).rejects.toThrow();
    expect([...phone.stores.keys()]).toEqual(["fairshare-1"]);
    expect(await old.ask("/", { mode: "navigate" })).toContain("page 1");
  });

  it("can be removed again, leaving other saved data alone", async () => {
    const phone = device();
    await run(worker(1), phone, siteFor("1")).emit("install");
    await phone.caches.open("something-else");
    const remover = run(readFileSync("pwa/remove-worker.js", "utf8"), phone, siteFor("2"));
    await remover.emit("install");
    expect(remover.skipWaiting).toHaveBeenCalledOnce();
    await remover.emit("activate");
    expect([...phone.stores.keys()]).toEqual(["something-else"]);
    expect(remover.unregister).toHaveBeenCalledOnce();
    expect(await remover.ask("/", { mode: "navigate" })).toBeNull();
  });
});

describe("the installable app", () => {
  it("names icons that exist and opens inside the app", () => {
    const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as { start_url: string; display: string; icons: { src: string; purpose?: string }[] };
    expect(manifest).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone" });
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
    for (const { src } of manifest.icons) expect(existsSync(`public${src}`), src).toBe(true);
    for (const path of filesToKeep([], "postcard").slice(1)) expect(existsSync(`public${path}`), path).toBe(true);
    expect(readFileSync("index.html", "utf8")).toContain('rel="manifest"');
  });

  it("asks no other site for fonts", () => {
    expect(readFileSync("src/styles.css", "utf8") + readFileSync("src/fonts.css", "utf8")).not.toMatch(/https?:\/\/fonts/);
  });
});
