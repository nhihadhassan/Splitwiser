import { useEffect, useState } from "react";
import type { CurrencyCode, Expense, FxSnapshot } from "./types";
import { decimalFraction, isForeign } from "./utils/currency";
import { isValidCalendarDate, today } from "./utils/dates";

const STALE_AFTER_MS = 12 * 60 * 60 * 1_000;
const TIMEOUT_MS = 8_000;

/** There is no rate for a day that has not happened yet. */
export function rateRequestDate(date: string): string {
  return date > today() ? today() : date;
}

const storageKey = (base: CurrencyCode, quote: CurrencyCode) => `fairshare:fx:${base}:${quote}`;

function usableRate(rate: unknown, rateDate: unknown): boolean {
  if (typeof rate !== "string" || rate.length > 64 || typeof rateDate !== "string" || !isValidCalendarDate(rateDate)) return false;
  try {
    decimalFraction(rate);
    return true;
  } catch {
    return false;
  }
}

/** The last rate seen for this pair on this device. */
export function savedRate(base: CurrencyCode, quote: CurrencyCode): FxSnapshot | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(base, quote)) ?? "null");
    if (saved?.base !== base || saved.quote !== quote || !usableRate(saved.rate, saved.rateDate) || !Number.isFinite(Date.parse(saved.fetchedAt))) return null;
    return { rate: saved.rate, rateDate: saved.rateDate, source: "frankfurter", fetchedAt: saved.fetchedAt };
  } catch {
    return null;
  }
}

function saveRate(base: CurrencyCode, quote: CurrencyCode, fx: FxSnapshot) {
  // Looking up the rate for an old cost must not replace a newer one.
  if ((savedRate(base, quote)?.rateDate ?? "") > fx.rateDate) return;
  try {
    localStorage.setItem(storageKey(base, quote), JSON.stringify({ base, quote, ...fx }));
  } catch {
    // Storage that is full or blocked only costs the offline fallback.
  }
}

export async function fetchRate(base: CurrencyCode, quote: CurrencyCode, date: string, signal?: AbortSignal): Promise<FxSnapshot> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener("abort", stop);
  const timeout = setTimeout(stop, TIMEOUT_MS);
  try {
    const response = await fetch(`/api/fx?base=${base}&quote=${quote}&date=${rateRequestDate(date)}`, { signal: abort.signal });
    if (!response.ok) throw new Error("No rate is available.");
    const body = await response.json();
    if (body.base !== base || body.quote !== quote || !usableRate(body.rate, body.date)) throw new Error("No rate is available.");
    const fx: FxSnapshot = { rate: body.rate, rateDate: body.date, source: "frankfurter", fetchedAt: body.fetchedAt ?? new Date().toISOString() };
    saveRate(base, quote, fx);
    return fx;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", stop);
  }
}

export type RateState =
  | { status: "loading" | "none" }
  | { status: "ready" | "last-known"; fx: FxSnapshot };

/** The rate for exactly this pair and date: an answer to an earlier request is never returned. */
export function useRate(base: CurrencyCode, quote: CurrencyCode, date: string, enabled: boolean): RateState {
  const request = enabled ? `${base}:${quote}:${rateRequestDate(date)}` : "";
  const [result, setResult] = useState<{ request: string; state: RateState }>();
  const [attempt, setAttempt] = useState(0);
  const missing = Boolean(request) && result?.request === request && result.state.status !== "ready";

  // Back online: ask again.
  useEffect(() => {
    if (!missing) return;
    const again = () => setAttempt((count) => count + 1);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [missing]);

  useEffect(() => {
    if (!request) return;
    const [from, to, day] = request.split(":");
    const abort = new AbortController();
    fetchRate(from, to, day, abort.signal).then(
      (fx) => { if (!abort.signal.aborted) setResult({ request, state: { status: "ready", fx } }); },
      () => {
        if (abort.signal.aborted) return;
        const fx = savedRate(from, to);
        setResult({ request, state: fx ? { status: "last-known", fx } : { status: "none" } });
      },
    );
    return () => abort.abort();
  }, [request, attempt]);

  return result && result.request === request ? result.state : { status: "loading" };
}

const refreshed = new Set<string>();

/** "BRL:CAD" for each foreign currency among recent costs. */
function recentPairs(expenses: Expense[]): string {
  const recent = [...expenses].sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
  return [...new Set(recent.filter(isForeign).map((expense) => `${expense.originalCurrency}:${expense.homeCurrency ?? "CAD"}`))].join();
}

/** Keeps a recent rate on the device for later offline use. Once per pair per visit. */
export function useRefreshRates(expenses: Expense[]) {
  const pairs = recentPairs(expenses);
  useEffect(() => {
    for (const pair of pairs.split(",").filter(Boolean)) {
      const [base, quote] = pair.split(":");
      const age = Date.now() - Date.parse(savedRate(base, quote)?.fetchedAt ?? "");
      if (!navigator.onLine || refreshed.has(pair) || age < STALE_AFTER_MS) continue;
      refreshed.add(pair);
      void fetchRate(base, quote, today()).catch(() => undefined);
    }
  }, [pairs]);
}
