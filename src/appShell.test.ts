import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Worker = { state: string; postMessage: ReturnType<typeof vi.fn>; addEventListener: (name: string, handler: () => void) => void; become: (state: string) => void };
const worker = (state: string): Worker => {
  const handlers: Array<() => void> = [];
  const self: Worker = {
    state,
    postMessage: vi.fn(() => self.become("activated")),
    addEventListener: (_, handler) => { handlers.push(handler); },
    become: (next) => { self.state = next; handlers.forEach((handler) => handler()); },
  };
  return self;
};

let registration: { active: Worker | null; waiting: Worker | null; installing: Worker | null; update: ReturnType<typeof vi.fn>; addEventListener: (name: string, handler: () => void) => void };
let reload: ReturnType<typeof vi.fn>;
let register: ReturnType<typeof vi.fn>;
let origin: string;

/** Loads the module as a freshly opened page would. */
async function openPage() {
  vi.resetModules();
  const shell = await import("./appShell");
  shell.startAppShell();
  await vi.waitFor(() => { if (register.mock.calls.length) return; throw new Error("not registered"); }, { timeout: 50, interval: 1 }).catch(() => undefined);
  await Promise.resolve();
  return shell;
}

beforeEach(() => {
  registration = { active: worker("activated"), waiting: null, installing: null, update: vi.fn(async () => undefined), addEventListener: () => undefined };
  reload = vi.fn();
  register = vi.fn(async () => registration);
  origin = "https://fairshare.nhihadhassan.ca";
  const location = { reload, get origin() { return origin; } };
  vi.stubEnv("PROD", true);
  vi.stubGlobal("window", { location, matchMedia: () => ({ matches: false }), addEventListener: () => undefined });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => undefined });
  vi.stubGlobal("navigator", { onLine: true, serviceWorker: { controller: {}, register, addEventListener: () => undefined } });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("keeping the app up to date", () => {
  it("looks for a new version every time it opens, and never reloads by itself", async () => {
    registration.waiting = worker("installed");
    await openPage();
    expect(register).toHaveBeenCalledWith("/sw.js", { updateViaCache: "none" });
    expect(registration.update).toHaveBeenCalledOnce();
    expect(registration.waiting.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("switches to the waiting version, then reloads, when Update is pressed", async () => {
    const next = registration.waiting = worker("installed");
    const shell = await openPage();
    await shell.openNewestVersion();
    expect(next.postMessage).toHaveBeenCalledWith("update");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("fetches the newest version first if none is waiting", async () => {
    const shell = await openPage();
    const next = worker("installing");
    registration.update = vi.fn(async () => { registration.installing = next; });
    await shell.openNewestVersion();
    expect(next.postMessage).toHaveBeenCalledWith("update");
    expect(reload).toHaveBeenCalledOnce();
  });

  it("asks for a new version once when the server stops accepting this one", async () => {
    const shell = await openPage();
    registration.update.mockClear();
    shell.noteServerVersion(new Response("{}", { headers: { "X-FairShare-Minimum": String(__APP_BUILD__) } }));
    expect(registration.update).not.toHaveBeenCalled();
    shell.noteServerVersion(new Response("{}", { headers: { "X-FairShare-Minimum": String(__APP_BUILD__ + 1) } }));
    expect(registration.update).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("saves nothing at the old address", async () => {
    origin = "https://splitwiser-xi.vercel.app";
    await openPage();
    expect(register).not.toHaveBeenCalled();
  });
});
