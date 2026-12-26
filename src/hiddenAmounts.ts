import { useSyncExternalStore } from "react";
import { maskAmounts } from "./utils/money";

const KEY = "fairshare-hide-amounts";
const listeners = new Set<() => void>();
let hidden = false;

/** Before the first paint, so an amount never flashes on screen. */
export function startHiddenAmounts() {
  try { hidden = localStorage.getItem(KEY) === "1"; } catch { hidden = false; }
  maskAmounts(hidden);
}

export function hideAmounts(next: boolean) {
  hidden = next;
  maskAmounts(next);
  try {
    if (next) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    // It still applies until the app is closed.
  }
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const current = () => hidden;
export const useAmountsHidden = () => useSyncExternalStore(subscribe, current, current);
