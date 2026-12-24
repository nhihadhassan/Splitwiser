import { useSyncExternalStore } from "react";
import { isOldAddress } from "./site";

/** Chrome's own install question, held until the person asks for it. */
interface InstallPrompt extends Event {
  prompt: () => Promise<unknown>;
}

interface AppShell {
  /** A newer version is on this device, waiting to be chosen. */
  updateReady: boolean;
  /** The server no longer accepts changes from this version. */
  updateRequired: boolean;
  /** The app itself is saved on this device. */
  opensOffline: boolean;
  installPrompt: InstallPrompt | null;
}

const CHECK_EVERY_MS = 60 * 60 * 1000;
const UPDATE_LIMIT_MS = 20_000;

let shell: AppShell = { updateReady: false, updateRequired: false, opensOffline: false, installPrompt: null };
let registration: ServiceWorkerRegistration | null = null;
let checkedAt = 0;
const listeners = new Set<() => void>();

function change(next: Partial<AppShell>) {
  shell = { ...shell, ...next };
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const current = () => shell;
export const useAppShell = () => useSyncExternalStore(subscribe, current, current);

function checkForUpdate() {
  checkedAt = Date.now();
  registration?.update().catch(() => undefined);
}

/** Reads the oldest version the server still accepts, sent only when one is set. */
export function noteServerVersion(response: Response) {
  const oldest = Number(response.headers.get("X-FairShare-Minimum"));
  if (response.status !== 426 && !(oldest > __APP_BUILD__)) return;
  if (!shell.updateRequired) change({ updateRequired: true });
  if (!shell.updateReady) checkForUpdate();
}

/** Opens the newest version. Only ever called from a button: it reloads the page. */
export async function openNewestVersion() {
  const limit = new Promise((resolve) => { setTimeout(resolve, UPDATE_LIMIT_MS); });
  if (registration && navigator.onLine && !registration.waiting) {
    await Promise.race([registration.update().catch(() => undefined), limit]);
  }
  const next = registration?.waiting ?? registration?.installing;
  if (next) {
    const settled = new Promise<void>((resolve) => {
      next.addEventListener("statechange", () => { if (next.state === "activated" || next.state === "redundant") resolve(); });
    });
    next.postMessage("update");
    await Promise.race([settled, limit]);
  }
  window.location.reload();
}

export const isInstalled = () => window.matchMedia("(display-mode: standalone)").matches
  || (navigator as { standalone?: boolean }).standalone === true;

/** Saves the app on this device and watches for newer versions. */
export function startAppShell() {
  // The old address stays online-only, so nobody settles in there.
  if (isOldAddress() || !import.meta.env.PROD) return;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    change({ installPrompt: event as InstallPrompt });
  });
  window.addEventListener("appinstalled", () => change({ installPrompt: null }));
  // Browsers may clear a website's saved data to make room unless asked not to.
  if (isInstalled()) void navigator.storage?.persist?.().catch(() => undefined);
  if (!__OFFLINE_APP__ || !("serviceWorker" in navigator)) return;

  const { serviceWorker } = navigator;
  // Another window can switch versions; this one then needs a reload to follow.
  let replaced = false;
  if (serviceWorker.controller) serviceWorker.addEventListener("controllerchange", () => { replaced = true; look(); });
  const look = () => change({
    updateReady: replaced || Boolean(registration?.waiting && registration.active),
    opensOffline: Boolean(registration?.active),
  });
  const watch = () => registration?.installing?.addEventListener("statechange", look);
  serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((found) => {
    registration = found;
    found.addEventListener("updatefound", watch);
    watch();
    look();
    // Registering again does not look for a new version, and the browser's own
    // check comes late enough for a quick visit to miss it.
    if (found.active) checkForUpdate();
    else checkedAt = Date.now();
  }).catch(() => undefined);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - checkedAt > CHECK_EVERY_MS) checkForUpdate();
  });
}
