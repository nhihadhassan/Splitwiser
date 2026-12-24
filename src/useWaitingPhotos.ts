import { useCallback, useEffect, useRef, useState } from "react";
import { CloudSyncError, uploadPhoto, type TokenProvider } from "./cloud";
import { loadOfflineAccount } from "./offline";
import { loadPhotos, markQueued, photoInTheWay, photoStep, removePhotos, savePhoto, type WaitingPhoto } from "./photos";
import type { AppState, MutationCommand } from "./types";

const RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60 * 1000;
/** After this many failed tries in a row, say so instead of trying quietly. */
const QUIET_TRIES = 4;

/** An answer that trying again a moment later will not change. */
const isAnswer = (error: unknown) => error instanceof CloudSyncError && [400, 403, 404, 409, 413, 429, 503].includes(error.status);

export interface WaitingPhotos {
  waiting: WaitingPhoto[];
  /** Why a photo stopped being sent, by photo id. */
  problems: Record<string, string>;
  /** Shows a photo that has just been stored on the device. */
  show: (photo: WaitingPhoto) => void;
  discard: (ids: string[]) => Promise<void>;
  /** Sends a stopped photo again, in place of any photo now on its cost. */
  retry: (id: string) => Promise<void>;
}

/**
 * Sends receipt photos one at a time, only once every other change is saved.
 * A photo that cannot be sent therefore never holds up a cost.
 */
export function useWaitingPhotos({ accountId, enabled, settled, heldCount, getToken, current, attach, checkLedger }: {
  accountId: string;
  enabled: boolean;
  /** Online, signed in, and nothing else left to send. */
  settled: boolean;
  /** Changes waiting for a decision; a photo may depend on what is decided. */
  heldCount: number;
  getToken: TokenProvider | undefined;
  current: () => { state: AppState; commands: MutationCommand[]; checkedAt: number };
  /** Queues the change that puts an uploaded photo on its cost. Resolves once it is stored. */
  attach: (photo: WaitingPhoto) => Promise<unknown>;
  checkLedger: () => Promise<void>;
}): WaitingPhotos {
  const [waiting, setWaiting] = useState<WaitingPhoto[]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const problemsRef = useRef(problems);
  problemsRef.current = problems;
  const settledRef = useRef(settled);
  settledRef.current = settled;
  const running = useRef(false);
  const again = useRef(false);
  const tries = useRef(0);
  const timer = useRef(0);
  const missingSince = useRef(new Map<string, number>());
  const life = useRef<AbortController | null>(null);

  const setProblem = useCallback((id: string, problem?: string) => {
    const { [id]: _previous, ...rest } = problemsRef.current;
    problemsRef.current = problem ? { ...rest, [id]: problem } : rest;
    setProblems(problemsRef.current);
  }, []);

  const drop = useCallback(async (ids: string[]) => {
    setWaiting((photos) => photos.filter((photo) => !ids.includes(photo.id)));
    ids.forEach((id) => { setProblem(id); missingSince.current.delete(id); });
    await removePhotos(ids).catch(() => undefined);
  }, [setProblem]);

  const pass = useCallback(async (signal: AbortSignal) => {
    // Another window may have added photos, or sent these.
    const photos = await loadPhotos(accountId);
    if (signal.aborted) return;
    setWaiting(photos);
    for (const photo of photos) {
      if (!settledRef.current || !getToken) return;
      const stored = await loadOfflineAccount(accountId);
      if (signal.aborted || !settledRef.current) return;
      const { state, commands, checkedAt } = current();
      const step = photoStep(photo, state, [...commands, ...stored?.outbox ?? [], ...(stored?.parked ?? []).map((entry) => entry.command)]);
      if (step === "wait") continue;
      if (step === "missing") {
        const since = missingSince.current.get(photo.id);
        // Only a ledger read after noticing can prove the cost is really gone.
        if (since !== undefined && checkedAt > since) await drop([photo.id]);
        else if (since === undefined) {
          missingSince.current.set(photo.id, Date.now());
          await new Promise((resolve) => { setTimeout(resolve, 5); });
          await checkLedger();
          again.current = true;
        }
        continue;
      }
      missingSince.current.delete(photo.id);
      if (step === "done") {
        await drop([photo.id]);
        continue;
      }
      if (problemsRef.current[photo.id]) continue;
      if (photoInTheWay(photo, state)) {
        setProblem(photo.id, "Someone else added a photo to this cost.");
        continue;
      }
      try {
        await uploadPhoto(getToken, photo, state.expenses.find((expense) => expense.id === photo.expenseId)?.groupId ?? null, signal);
      } catch (error) {
        if (signal.aborted) return;
        tries.current += 1;
        if (isAnswer(error) || tries.current >= QUIET_TRIES) {
          setProblem(photo.id, isAnswer(error) ? (error as Error).message : "This photo couldn’t be sent. Check your connection.");
          tries.current = 0;
          continue;
        }
        timer.current = window.setTimeout(() => runRef.current(), Math.min(RETRY_MS * 2 ** (tries.current - 1), MAX_RETRY_MS));
        return;
      }
      tries.current = 0;
      if (signal.aborted) return;
      // It may have been removed while it was on its way.
      if (!(await loadPhotos(accountId)).some((item) => item.id === photo.id)) continue;
      // Queued first: closing the app in between only sends the same change again.
      try {
        await attach(photo);
      } catch (error) {
        setProblem(photo.id, (error as Error).message);
        continue;
      }
      await markQueued(photo.id).catch(() => undefined);
    }
  }, [accountId, attach, checkLedger, current, drop, getToken, setProblem]);

  const run = useCallback(async () => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted) return;
    if (running.current) { again.current = true; return; }
    running.current = true;
    window.clearTimeout(timer.current);
    try {
      do {
        again.current = false;
        await pass(signal);
      } while (again.current && !signal.aborted);
    } catch {
      // Photo storage is unavailable; there is nothing to send.
    } finally {
      running.current = false;
    }
  }, [pass]);
  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    life.current = controller;
    void loadPhotos(accountId).then((photos) => { if (!controller.signal.aborted) setWaiting(photos); }, () => undefined);
    return () => { controller.abort(); window.clearTimeout(timer.current); };
  }, [accountId, enabled]);

  useEffect(() => { if (enabled && settled) void runRef.current(); }, [enabled, heldCount, settled, waiting.length]);

  return {
    waiting,
    problems,
    show: useCallback((photo) => setWaiting((photos) => [...photos.filter((item) => item.id !== photo.id), photo]), []),
    discard: drop,
    retry: useCallback(async (id) => {
      const photo = (await loadPhotos(accountId).catch(() => [])).find((item) => item.id === id);
      const inTheWay = photo && photoInTheWay(photo, current().state);
      if (inTheWay) await savePhoto({ ...photo, replaces: inTheWay.id });
      tries.current = 0;
      setProblem(id);
      void runRef.current();
    }, [accountId, current, setProblem]),
  };
}
