import {
  useCallback,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AppState,
  Expense,
  Group,
  Person,
  ReconciliationState,
  SessionProfile,
  Settlement,
  FinancialMutation,
  MutationCommand,
} from "./types";
import {
  CloudSyncError,
  loadAuthorizedState,
  loadNewerState,
  sendMutation,
  tokenProviderFor,
  type TokenProvider,
} from "./cloud";
import { applyFinancialMutation, changeIdOf, itemFor, targetOf } from "./domain";
import {
  applyQueueChange,
  cachedSessionFor,
  createCommand,
  familyOf,
  flushQueue,
  loadOfflineAccount,
  lockOfflineAccount,
  onlyMarks,
  replayOfflineOutbox,
  saveOfflineAccount,
  updateOfflineQueue,
  type OfflineQueue,
  type ParkedChange,
  type QueueChange,
} from "./offline";
import { ensureReconciliationWorkspace, removeExpenseFromReconciliation, syncExpenseToReconciliation } from "./reconciliation";
import { seedState } from "./seed";
import { normalizeExpenseCategory } from "./utils/categories";
import { removePhotos, savePhoto, type WaitingPhoto } from "./photos";
import { useWaitingPhotos, type WaitingPhotos } from "./useWaitingPhotos";
import { useGuardedSignOut } from "./components/useGuardedSignOut";

export const ME = "me";

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export type Action =
  | { type: "addPerson"; person: Person }
  | { type: "addGroup"; group: Group }
  | { type: "updateGroup"; group: Group }
  | { type: "deleteGroup"; groupId: string }
  | { type: "addExpense"; expense: Expense }
  | { type: "updateExpense"; expense: Expense; removedReceiptId?: string }
  | Extract<FinancialMutation, { type: "attachReceipt" }>
  | { type: "updateLinkedExpense"; expense: Expense; reconciliation: ReconciliationState }
  | { type: "deleteExpense"; expenseId: string }
  | { type: "addSettlement"; settlement: Settlement }
  | { type: "deleteSettlement"; settlementId: string }
  | { type: "setTripStatus"; groupId: string; status: "open" | "closed"; reason?: string; allowUnreconciled?: boolean }
  | { type: "updateReconciliation"; reconciliation: ReconciliationState }
  | Extract<FinancialMutation, { type: "addTripItems" | "updateTripItem" | "deleteTripItem" | "setTripMarks" | "confirmSettlement" | "setPayPal" | "pickItems" }>
  | { type: "applyCommand"; mutation: FinancialMutation; actorPersonId: string }
  | { type: "replace"; state: AppState }
  | { type: "hydrate"; state: AppState };

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "applyCommand":
      return applyFinancialMutation(state, action.mutation, action.actorPersonId);
    case "addPerson":
      return { ...state, people: [...state.people, action.person] };
    case "addGroup":
      return { ...state, groups: [...state.groups, action.group] };
    case "updateGroup":
      return {
        ...state,
        groups: state.groups.map((g) => (g.id === action.group.id ? action.group : g)),
      };
    case "deleteGroup":
      {
        const groupExpenseIds = state.expenses
          .filter((expense) => expense.groupId === action.groupId)
          .map((expense) => expense.id);
        const reconciliation = groupExpenseIds.reduce(
          (current, expenseId) => removeExpenseFromReconciliation(current, expenseId),
          state.reconciliation,
        );
      return {
        ...state,
        groups: state.groups.filter((g) => g.id !== action.groupId),
        expenses: state.expenses.filter((e) => e.groupId !== action.groupId),
        settlements: state.settlements.filter((s) => s.groupId !== action.groupId),
        tripItems: state.tripItems?.filter((item) => item.groupId !== action.groupId),
        reconciliation,
      };
      }
    case "addExpense":
      return {
        ...state,
        expenses: [...state.expenses, action.expense],
        reconciliation: syncExpenseToReconciliation(state.reconciliation, action.expense, [...state.expenses, action.expense]),
      };
    case "updateExpense":
      return {
        ...state,
        expenses: state.expenses.map((e) => (e.id === action.expense.id ? action.expense : e)),
        reconciliation: syncExpenseToReconciliation(state.reconciliation, action.expense, state.expenses),
      };
    case "updateLinkedExpense":
      return {
        ...state,
        expenses: state.expenses.map((e) => (e.id === action.expense.id ? action.expense : e)),
        reconciliation: action.reconciliation,
      };
    case "deleteExpense":
      return {
        ...state,
        expenses: state.expenses.filter((e) => e.id !== action.expenseId),
        reconciliation: removeExpenseFromReconciliation(state.reconciliation, action.expenseId),
      };
    case "addSettlement":
      return { ...state, settlements: [...state.settlements, action.settlement] };
    case "deleteSettlement":
      return {
        ...state,
        settlements: state.settlements.filter((s) => s.id !== action.settlementId),
      };
    case "updateReconciliation":
      return { ...state, reconciliation: action.reconciliation };
    case "attachReceipt":
    case "addTripItems":
    case "updateTripItem":
    case "deleteTripItem":
    case "setTripMarks":
    case "confirmSettlement":
    case "pickItems":
    case "setPayPal":
    case "setTripStatus":
      return applyFinancialMutation(state, action, state.people[0]?.id ?? ME);
    case "replace":
      return normalizeState(action.state);
    case "hydrate":
      return action.state;
  }
}

function normalizeState(
  state: Omit<AppState, "reconciliation"> & Partial<AppState>,
): AppState {
  const fallback = seedState().reconciliation;
  const saved = state.reconciliation ?? fallback;
  const normalized: AppState = {
    ...state,
    dataMigrations: state.dataMigrations ?? [],
    reconciliation: {
      ...fallback,
      ...saved,
      decisions: saved.decisions ?? {},
      matches: saved.matches ?? {},
      cashTransactions: saved.cashTransactions ?? [],
      secondaryCashTransactions: saved.secondaryCashTransactions ?? [],
      cardTransactions: saved.cardTransactions ?? {},
      exportTransactions: saved.exportTransactions ?? {},
    },
  } as AppState;
  normalized.expenses = normalized.expenses.map((expense) => ({
    ...expense,
    category: normalizeExpenseCategory(expense.category, expense.description),
    homeCurrency: expense.homeCurrency ?? normalized.groups.find((group) => group.id === expense.groupId)?.homeCurrency ?? state.defaultCurrency ?? "CAD",
    originalCurrency: expense.originalCurrency ?? expense.homeCurrency ?? normalized.groups.find((group) => group.id === expense.groupId)?.homeCurrency ?? state.defaultCurrency ?? "CAD",
    originalAmountMinor: expense.originalAmountMinor ?? expense.amount,
    fx: expense.fx ?? { rate: "1", rateDate: expense.date, source: "identity" },
  }));
  normalized.defaultCurrency = normalized.defaultCurrency ?? "CAD";
  normalized.groups = normalized.groups.map((group) => ({ ...group, homeCurrency: group.homeCurrency ?? normalized.defaultCurrency }));
  normalized.settlements = normalized.settlements.map((settlement) => ({ ...settlement, currency: settlement.currency ?? normalized.groups.find((group) => group.id === settlement.groupId)?.homeCurrency ?? normalized.defaultCurrency }));
  normalized.reconciliation.workspace = ensureReconciliationWorkspace(
    normalized.reconciliation,
    normalized.expenses.filter((expense) => expense.groupId),
    normalized.groups,
  );
  return normalized;
}

function emptyState(): AppState {
  return normalizeState(seedState());
}

/** After this long the whole ledger is read again, whatever the quick check says. */
const CONFIRMED_FOR_MS = 10 * 60 * 1000;

const MARKS_WAIT_MS = 2_500;

const EMPTY_QUEUE: OfflineQueue = { outbox: [], parked: [], attempted: [] };

export type CloudStatus = "local" | "offline" | "connecting" | "saving" | "synced" | "error" | "conflict";

interface CloudControls {
  status: CloudStatus;
  error: string | null;
  lastSavedAt: string | null;
  /** Everything not saved online, including held changes. */
  pendingCount: number;
  /** Changes waiting to be sent. */
  queuedCount: number;
  /** Changes that could not be applied and need a decision. */
  parked: ParkedChange[];
  retry: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Makes a held change, and what was built on it, again on the current ledger. */
  retryParked: (id: string) => Promise<void>;
  discardParked: (id: string) => Promise<void>;
}

interface StoreValue {
  state: AppState;
  dispatch: (action: Action) => void;
  peopleById: Map<string, Person>;
  session: SessionProfile;
  currentPersonId: string;
  getToken: TokenProvider | null;
  /** Signs out, asking first when changes have not been saved online. */
  requestSignOut: (() => void) | null;
  undo: { message: string; run: () => void } | null;
  cloud: CloudControls;
  /** Receipt photos on this device that the server does not have yet. */
  photos: WaitingPhotos;
  /**
   * Saves a cost together with a photo, which is sent later. The photo is stored
   * before the cost, so one never exists without the other. null gives up a waiting photo.
   */
  saveExpense: (mutation: Extract<FinancialMutation, { type: "addExpense" | "updateExpense" }>, photo?: NewPhoto | null) => Promise<void>;
}

export type NewPhoto = Pick<WaitingPhoto, "receipt" | "bytes" | "replaces">;

const StoreContext = createContext<StoreValue | null>(null);

export function canFlushCloudQueue(options: {
  localOnly: boolean;
  hasTokenProvider: boolean;
  isFlushing: boolean;
  pendingCount: number;
  hasSession: boolean;
}): boolean {
  return !options.localOnly
    && options.hasTokenProvider
    && !options.isFlushing
    && options.pendingCount > 0
    && options.hasSession;
}

/** False until the ledger has been checked online. */
export function hasReachedCloud(status: CloudStatus): boolean {
  return status !== "local" && status !== "connecting" && status !== "offline";
}

export function shouldAutoFlushCloudQueue(status: CloudStatus): boolean {
  return status === "saving";
}

const LOCAL_SESSION: SessionProfile = {
  accountId: "local-owner",
  personId: ME,
  role: "owner",
  displayName: "You",
  capabilities: { manageInvites: true, manageAllGroups: true, reconcile: true, moderateSocial: true },
};

type StoreProviderProps = {
  children: ReactNode;
  accountId: string;
  getToken?: TokenProvider;
  /** False while the saved ledger is open but sign-in has not confirmed whose it is. Nothing is sent or fetched until then. */
  signedIn?: boolean;
  /** Signs out and erases this account's data from the device. */
  onSignOut?: () => Promise<void>;
  localOnly?: boolean;
};

function isMutationAction(action: Action): action is FinancialMutation {
  return action.type !== "replace" && action.type !== "hydrate" && action.type !== "applyCommand";
}

/** How often an open app looks for other people's changes, and for how long after the last touch. */
const WATCH_EVERY_MS = 15_000;
const WATCH_FOR_MS = 5 * 60_000;

export function StoreProvider({ children, accountId, getToken: sessionToken, signedIn = true, onSignOut, localOnly = false }: StoreProviderProps) {
  const getToken = useMemo(
    () => sessionToken ? tokenProviderFor(accountId, sessionToken) : undefined,
    [accountId, sessionToken],
  );
  const [state, rawDispatch] = useReducer(reducer, undefined, emptyState);
  const [session, setSession] = useState<SessionProfile | null>(localOnly ? LOCAL_SESSION : null);
  const [queue, setQueue] = useState<OfflineQueue>(EMPTY_QUEUE);
  const [bootstrapped, setBootstrapped] = useState(localOnly);
  const [cloudStatus, setCloudStatus] = useState<CloudStatus>(localOnly ? "local" : "connecting");
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [undoTarget, setUndoTarget] = useState<{ expenseId: string; commandId: string; description: string } | null>(null);
  const stateRef = useRef(state);
  const queueRef = useRef(queue);
  /** New commands storage has not confirmed yet. */
  const unsaved = useRef(new Map<string, MutationCommand>());
  const commits = useRef(0);
  const sessionRef = useRef(session);
  const cloudRevision = useRef(0);
  /** The state exactly as the server last sent it. Any change made here replaces the state, which ends the match. */
  const confirmed = useRef<{ state: AppState; revision: number; at: number; updatedAt: string } | null>(null);
  const flushing = useRef(false);
  const refreshAfterFlush = useRef(false);
  const connection = useRef<AbortController | null>(null);
  const pulling = useRef<AbortSignal | null>(null);
  const undoTimer = useRef<number | null>(null);
  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;
  const canReachCloud = useCallback(() => navigator.onLine && signedInRef.current, []);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => { sessionRef.current = session; }, [session]);

  const setMemory = useCallback((next: OfflineQueue) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  // Memory changes at once; storage merges the same change with what other windows wrote.
  const commitQueue = useCallback(async (change: QueueChange) => {
    const optimistic = applyQueueChange(queueRef.current, change);
    setMemory(optimistic.queue);
    const requeued = change.requeue?.commands ?? [];
    for (const command of [...change.add ?? [], ...requeued]) unsaved.current.set(command.id, command);
    for (const id of [...change.remove ?? [], ...optimistic.removed]) unsaved.current.delete(id);
    const add = [...unsaved.current.values()].filter((command) => !requeued.includes(command));
    commits.current += 1;
    try {
      const result = await updateOfflineQueue(accountId, { ...change, add }, cloudRevision.current);
      for (const command of [...add, ...requeued]) unsaved.current.delete(command.id);
      commits.current -= 1;
      if (!commits.current) {
        const memory = queueRef.current;
        const known = new Set([...memory.outbox, ...memory.parked.map((entry) => entry.command)].map((command) => command.id));
        const foreign = result.queue.outbox.filter((command) => !known.has(command.id));
        // Show what another window queued before anything here is built on top of it.
        if (foreign.length && sessionRef.current) {
          stateRef.current = replayOfflineOutbox(stateRef.current, foreign, sessionRef.current.personId);
          rawDispatch({ type: "hydrate", state: stateRef.current });
        }
        setMemory(result.queue);
      }
      return result;
    } catch {
      // Storage is unavailable: carry on from memory and try again with the next change.
      commits.current -= 1;
      return optimistic;
    }
  }, [accountId, setMemory]);

  const adoptSnapshot = useCallback((snapshot: Awaited<ReturnType<typeof loadAuthorizedState>>) => {
    if (snapshot.session.accountId !== accountId) throw new CloudSyncError("The workspace session changed. Open it again to continue.", 403, true);
    const pending = queueRef.current.outbox;
    const hydrated = replayOfflineOutbox(normalizeState(snapshot.state), pending, snapshot.session.personId);
    cloudRevision.current = snapshot.revision;
    sessionRef.current = snapshot.session;
    setSession(snapshot.session);
    stateRef.current = hydrated;
    confirmed.current = pending.length ? null : { state: hydrated, revision: snapshot.revision, at: Date.now(), updatedAt: snapshot.updatedAt };
    rawDispatch({ type: "hydrate", state: hydrated });
    setLastSavedAt(snapshot.updatedAt);
    setCloudError(null);
    setCloudStatus(pending.length ? "saving" : "synced");
  }, [accountId]);

  const handleCloudError = useCallback((error: unknown) => {
    const accessDenied = error instanceof CloudSyncError && error.accessDenied;
    if (accessDenied) {
      // Hide the ledger, but never drop unsent changes: the rejection may only
      // mean an expired session or a sign-in configuration mistake.
      sessionRef.current = null;
      setSession(null);
      void commitQueue({});
      void lockOfflineAccount(accountId).catch(() => undefined);
    }
    setCloudError(error instanceof Error ? error.message : "Could not reach your private ledger.");
    setCloudStatus(navigator.onLine ? "error" : "offline");
  }, [accountId, commitQueue]);

  const confirmedFor = useCallback((shown: AppState) => {
    const known = confirmed.current;
    return known && known.state === shown && known.revision === cloudRevision.current ? known : null;
  }, []);

  const saveSnapshot = useCallback((shown: AppState, activeSession: SessionProfile, outbox: MutationCommand[]) => {
    const known = confirmedFor(shown);
    void saveOfflineAccount({
      accountId, revision: cloudRevision.current, state: shown, session: activeSession, updatedAt: Date.now(),
      applied: outbox.map((command) => command.id),
      ...(known && { confirmed: { at: known.at, updatedAt: known.updatedAt } }),
    }).catch(() => undefined);
  }, [accountId, confirmedFor]);

  /** `full` reads the whole ledger even if nothing seems to have changed. */
  const pullFromCloud = useCallback(async ({ background = false, full = false } = {}) => {
    const signal = connection.current?.signal;
    if (localOnly || !getToken || !signal || signal.aborted || pulling.current === signal || flushing.current) return;
    if (!canReachCloud()) {
      setCloudStatus("offline");
      return;
    }
    const startingRevision = cloudRevision.current;
    pulling.current = signal;
    if (!background) {
      setCloudStatus("connecting");
      setCloudError(null);
    }
    try {
      const known = !full && sessionRef.current && !queueRef.current.outbox.length ? confirmedFor(stateRef.current) : null;
      const age = known ? Date.now() - known.at : -1;
      const snapshot = known && age >= 0 && age < CONFIRMED_FOR_MS
        ? await loadNewerState(getToken, known.revision, signal)
        : await loadAuthorizedState(getToken, signal);
      if (signal.aborted || flushing.current || cloudRevision.current !== startingRevision) return;
      await commitQueue({});
      if (signal.aborted || flushing.current || cloudRevision.current !== startingRevision) return;
      if (!snapshot) {
        setLastSavedAt(known!.updatedAt);
        setCloudError(null);
        setCloudStatus(queueRef.current.outbox.length ? "saving" : "synced");
        return;
      }
      const same = background && sessionRef.current && !queueRef.current.outbox.length && snapshot.revision === cloudRevision.current;
      if (same && confirmedFor(stateRef.current)) {
        // Nothing to redraw, but the ten minutes start again.
        confirmed.current!.at = Date.now();
        saveSnapshot(stateRef.current, sessionRef.current!, []);
        return;
      }
      adoptSnapshot(snapshot);
    } catch (error) {
      if (!signal.aborted) handleCloudError(error);
    } finally {
      if (pulling.current === signal) pulling.current = null;
    }
  }, [adoptSnapshot, canReachCloud, commitQueue, confirmedFor, getToken, handleCloudError, localOnly, saveSnapshot]);

  useEffect(() => {
    const controller = new AbortController();
    if (localOnly) return () => controller.abort();
    connection.current = controller;
    void (async () => {
      try {
        const cached = await loadOfflineAccount(accountId);
        if (controller.signal.aborted) return;
        if (cached) {
          cloudRevision.current = cached.revision;
          setMemory({ outbox: cached.outbox, parked: cached.parked ?? [], attempted: cached.attempted ?? [] });
          const cachedSession = cachedSessionFor(cached, accountId);
          if (cached.state) {
            const { applied } = cached;
            const missing = applied && cachedSession ? cached.outbox.filter((command) => !applied.includes(command.id)) : [];
            const cachedState = replayOfflineOutbox(normalizeState(cached.state), missing, cachedSession?.personId ?? "");
            stateRef.current = cachedState;
            confirmed.current = cached.confirmed && !missing.length ? { ...cached.confirmed, state: cachedState, revision: cached.revision } : null;
            rawDispatch({ type: "hydrate", state: cachedState });
          }
          if (cachedSession) {
            sessionRef.current = cachedSession;
            setSession(cachedSession);
          }
        }
      } catch {
        // An unavailable cache must not prevent authenticated online access.
      }
      if (controller.signal.aborted) return;
      setBootstrapped(true);
      await pullFromCloud();
    })();
    return () => controller.abort();
  }, [accountId, localOnly, pullFromCloud, setMemory]);

  // The saved ledger opened first and sign-in came back for the same account.
  const wasSignedIn = useRef(signedIn);
  useEffect(() => {
    // Before the saved ledger has loaded, loading it ends with this same check.
    if (signedIn && !wasSignedIn.current && bootstrapped) void pullFromCloud();
    wasSignedIn.current = signedIn;
  }, [bootstrapped, pullFromCloud, signedIn]);

  useEffect(() => {
    if (localOnly || !bootstrapped) return;
    const refreshIfIdle = () => {
      if (document.visibilityState !== "visible" || flushing.current) return;
      // Another window may have added, sent or held changes meanwhile.
      void commitQueue({}).then(() => {
        if (cloudStatus === "synced" && !queueRef.current.outbox.length) void pullFromCloud({ background: true });
      });
    };
    const reconnect = () => {
      if (flushing.current) {
        refreshAfterFlush.current = true;
        return;
      }
      void pullFromCloud();
    };
    const goOffline = () => setCloudStatus("offline");
    // Asking whether anything changed costs no storage read, so an open app keeps up with everyone else.
    let touched = Date.now();
    const touch = () => { touched = Date.now(); };
    const timer = window.setInterval(() => { if (Date.now() - touched < WATCH_FOR_MS) refreshIfIdle(); }, WATCH_EVERY_MS);
    const onNews = (event: MessageEvent) => { if ((event.data as { type?: string } | null)?.type === "news") refreshIfIdle(); };
    const worker = "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
    worker?.addEventListener("message", onNews);
    window.addEventListener("pointerdown", touch);
    window.addEventListener("focus", touch);
    window.addEventListener("focus", refreshIfIdle);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", refreshIfIdle);
    return () => {
      window.clearInterval(timer);
      worker?.removeEventListener("message", onNews);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("focus", touch);
      window.removeEventListener("focus", refreshIfIdle);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", refreshIfIdle);
    };
  }, [bootstrapped, cloudStatus, commitQueue, localOnly, pullFromCloud]);

  useEffect(() => {
    // The ref clears as soon as access is rejected, before this render's session does.
    if (localOnly || !bootstrapped || !session || !sessionRef.current) return;
    saveSnapshot(state, session, queue.outbox);
  }, [bootstrapped, localOnly, queue, saveSnapshot, session, state]);

  const flushOutbox = useCallback(async () => {
    const signal = connection.current?.signal;
    if (!canFlushCloudQueue({
      localOnly,
      hasTokenProvider: Boolean(getToken),
      isFlushing: flushing.current,
      pendingCount: queueRef.current.outbox.length,
      hasSession: Boolean(sessionRef.current),
    }) || !getToken || !signal || signal.aborted || !canReachCloud()) return;
    flushing.current = true;
    setCloudStatus("saving");
    setCloudError(null);
    try {
      await flushQueue({
        aborted: () => signal.aborted,
        online: canReachCloud,
        pending: () => queueRef.current.outbox.length,
        revision: () => cloudRevision.current,
        setRevision: (revision) => { cloudRevision.current = revision; },
        commit: commitQueue,
        send: (command) => sendMutation(getToken, command, signal),
        load: () => loadAuthorizedState(getToken, signal),
        adopt: adoptSnapshot,
      });
      if (!signal.aborted) setCloudStatus(!navigator.onLine ? "offline" : queueRef.current.outbox.length ? "saving" : "synced");
    } catch (error) {
      if (!signal.aborted) handleCloudError(error);
    } finally {
      flushing.current = false;
      if (refreshAfterFlush.current) {
        refreshAfterFlush.current = false;
        if (!signal.aborted) void pullFromCloud();
      }
    }
  }, [adoptSnapshot, canReachCloud, commitQueue, getToken, handleCloudError, localOnly, pullFromCloud]);

  const autoFlushEnabled = shouldAutoFlushCloudQueue(cloudStatus);

  // The online snapshot must load before anything is sent.
  useEffect(() => {
    if (!autoFlushEnabled) return;
    if (!onlyMarks(queue.outbox)) {
      void flushOutbox();
      return;
    }
    // Each save counts towards the free storage allowance, so votes wait for the next tap.
    const wait = window.setTimeout(() => void flushOutbox(), MARKS_WAIT_MS);
    return () => window.clearTimeout(wait);
  }, [autoFlushEnabled, flushOutbox, queue.outbox]);

  // Changes picked up from another window while idle still need sending.
  useEffect(() => {
    if (cloudStatus === "synced" && queue.outbox.length) setCloudStatus(navigator.onLine ? "saving" : "offline");
  }, [cloudStatus, queue.outbox.length]);

  const enqueueMutation = useCallback((action: FinancialMutation, offerUndo = false, id?: string): Promise<unknown> | undefined => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    const command = createCommand(stateRef.current, queueRef.current.outbox, cloudRevision.current, action, id);
    let stored: Promise<unknown> | undefined;
    // Apply against the state from the current rendered interaction, then
    // advance the synchronous ref used by offline and undo bookkeeping. A
    // domain error thrown during reducer rendering would unmount the app.
    const nextState = applyFinancialMutation(stateRef.current, command.mutation, activeSession.personId, command.createdAt, command.id);
    stateRef.current = nextState;
    rawDispatch({ type: "hydrate", state: nextState });
    if (!localOnly) {
      stored = commitQueue({ add: [command] });
      setCloudStatus((status) => status === "synced" ? (navigator.onLine ? "saving" : "offline") : status);
    }
    if (offerUndo && action.type === "addExpense") {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      setUndoTarget({ expenseId: action.expense.id, commandId: command.id, description: action.expense.description });
      undoTimer.current = window.setTimeout(() => setUndoTarget(null), 8_000);
    }
    return stored;
  }, [commitQueue, localOnly]);

  const photos = useWaitingPhotos({
    accountId,
    enabled: !localOnly && Boolean(session),
    settled: cloudStatus === "synced" && !queue.outbox.length && signedIn,
    heldCount: queue.parked.length,
    getToken,
    current: useCallback(() => ({
      state: stateRef.current,
      commands: [...queueRef.current.outbox, ...queueRef.current.parked.map((entry) => entry.command)],
      checkedAt: confirmed.current?.at ?? 0,
    }), []),
    attach: useCallback(async ({ id, expenseId, receipt, replaces: chosen }: WaitingPhoto) => {
      // This person's own earlier photo can have landed since they chose this one.
      const present = stateRef.current.expenses.find((expense) => expense.id === expenseId)?.receipt;
      const replaces = present && present.createdBy === receipt.createdBy ? present.id : chosen;
      // The same id every time, so a photo sent from two windows is attached once.
      await enqueueMutation({ type: "attachReceipt", expenseId, receipt, replaces }, false, `photo-${id}`);
    }, [enqueueMutation]),
    checkLedger: useCallback(() => pullFromCloud({ background: true, full: true }), [pullFromCloud]),
  });
  const { waiting: waitingPhotos, problems: photoProblems, show: showPhoto, discard: discardPhotos } = photos;

  const saveExpense = useCallback<StoreValue["saveExpense"]>(async (mutation, added) => {
    const expenseId = mutation.expense.id;
    const photo: WaitingPhoto | undefined = added ? { ...added, id: added.receipt.id, accountId, expenseId } : undefined;
    if (photo) {
      await savePhoto(photo).catch(() => { throw new Error("This device has no room for the photo. Free up some space, or save without it."); });
    }
    try {
      enqueueMutation(mutation, mutation.type === "addExpense");
    } catch (error) {
      if (photo) await removePhotos([photo.id]).catch(() => undefined);
      throw error;
    }
    if (photo) showPhoto(photo);
    if (added !== undefined) {
      const earlier = waitingPhotos.filter((item) => item.expenseId === expenseId && item.id !== photo?.id && !item.queued);
      if (earlier.length) await discardPhotos(earlier.map((item) => item.id));
    }
  }, [accountId, discardPhotos, enqueueMutation, showPhoto, waitingPhotos]);

  const dispatch = useCallback((action: Action) => {
    if (!isMutationAction(action)) {
      rawDispatch(action);
      return;
    }
    enqueueMutation(action, action.type === "addExpense");
  }, [enqueueMutation]);

  const undoLastExpense = useCallback(async () => {
    if (!undoTarget) return;
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndoTarget(null);
    // Storage says whether any window has started sending it.
    const removed = localOnly ? [] : (await commitQueue({ undo: undoTarget.commandId })).removed;
    if (removed.includes(undoTarget.commandId)) {
      void discardPhotos(waitingPhotos.filter((photo) => photo.expenseId === undoTarget.expenseId).map((photo) => photo.id));
      const without = reducer(stateRef.current, { type: "deleteExpense", expenseId: undoTarget.expenseId });
      const nextState = {
        ...without,
        financialActivity: without.financialActivity?.filter((event) => event.entityId !== undoTarget.expenseId),
      };
      stateRef.current = nextState;
      rawDispatch({ type: "hydrate", state: nextState });
      if (!queueRef.current.outbox.length) {
        setCloudStatus((status) => status === "saving" ? (navigator.onLine ? "synced" : "offline") : status);
      }
    } else {
      enqueueMutation({ type: "deleteExpense", expenseId: undoTarget.expenseId });
    }
  }, [commitQueue, discardPhotos, enqueueMutation, localOnly, undoTarget, waitingPhotos]);

  const retryCloud = useCallback(async () => {
    if (sessionRef.current && queueRef.current.outbox.length && cloudStatus !== "offline") await flushOutbox();
    else await pullFromCloud();
  }, [cloudStatus, flushOutbox, pullFromCloud]);

  const retryParked = useCallback(async (id: string) => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    let view = stateRef.current;
    const from: string[] = [];
    const commands: MutationCommand[] = [];
    for (const { command: held } of familyOf(queueRef.current.parked, id)) {
      let mutation = held.mutation;
      if (targetOf(mutation) && !itemFor(view, mutation)) {
        // Removed by someone else. An edit can put it back; a delete has nothing left to do.
        if (mutation.type === "updateExpense") mutation = { type: "addExpense", expense: { ...mutation.expense, receipt: undefined } };
        else if (mutation.type === "updateGroup") mutation = { type: "addGroup", group: mutation.group };
        else if (mutation.type === "updateTripItem") mutation = { type: "addTripItems", items: [mutation.item] };
        else if (mutation.type !== "updateLinkedExpense") { from.push(held.id); continue; }
      }
      // A group edit never carries an older open or closed state back with it.
      if (mutation.type === "updateGroup") {
        const { status, closedAt } = itemFor(view, mutation) as Group;
        mutation = { ...mutation, group: { ...mutation.group, status, closedAt } };
      }
      // Built on what is on screen now, because the person has just chosen to.
      if (mutation.type === "updateExpense") {
        // Photos come and go separately, so the edit keeps whichever one is there now.
        const { receipt } = itemFor(view, mutation) as Expense;
        mutation = { ...mutation, expense: { ...mutation.expense, receipt: mutation.removedReceiptId === receipt?.id ? undefined : receipt, lastChangeId: changeIdOf(view, mutation) } };
      }
      if (mutation.type === "updateTripItem") mutation = { ...mutation, item: { ...mutation.item, lastChangeId: changeIdOf(view, mutation) } };
      if (mutation.type === "attachReceipt") mutation = { ...mutation, replaces: (itemFor(view, mutation) as Expense).receipt?.id };
      try {
        const command = createCommand(view, [...queueRef.current.outbox, ...commands], cloudRevision.current, mutation);
        view = applyFinancialMutation(view, command.mutation, activeSession.personId, command.createdAt, command.id);
        commands.push(command);
        from.push(held.id);
      } catch (error) {
        // Anything from here on stays held.
        setCloudError(error instanceof Error ? error.message : "This change no longer fits the ledger.");
        break;
      }
    }
    if (!from.length) return;
    stateRef.current = view;
    rawDispatch({ type: "hydrate", state: view });
    const saved = commitQueue({ requeue: { from, commands } });
    if (commands.length) setCloudStatus((status) => status === "synced" ? (navigator.onLine ? "saving" : "offline") : status);
    await saved;
  }, [commitQueue]);

  const discardParked = useCallback(async (id: string) => {
    setCloudError(null);
    await commitQueue({ remove: familyOf(queueRef.current.parked, id).map((entry) => entry.command.id) });
  }, [commitQueue]);

  const unsentPhotos = waitingPhotos.filter((photo) => !photo.queued).length;
  const photoStuck = Object.keys(photoProblems).length > 0;
  const pendingCount = queue.outbox.length + queue.parked.length + unsentPhotos;
  const signOut = useGuardedSignOut(accountId, pendingCount, onSignOut);

  const peopleById = useMemo(
    () => new Map(state.people.map((p) => [p.id, p])),
    [state.people],
  );

  const cloud = useMemo<CloudControls>(
    () => ({
      status: cloudStatus !== "synced" ? cloudStatus : queue.parked.length || photoStuck ? "conflict" : unsentPhotos ? "saving" : "synced",
      error: cloudError,
      lastSavedAt,
      pendingCount,
      queuedCount: queue.outbox.length,
      parked: queue.parked,
      retry: retryCloud,
      refresh: () => pullFromCloud({ full: true }),
      retryParked,
      discardParked,
    }),
    [
      cloudError,
      cloudStatus,
      discardParked,
      lastSavedAt,
      pendingCount,
      photoStuck,
      pullFromCloud,
      queue,
      retryCloud,
      retryParked,
      unsentPhotos,
    ],
  );

  const value = useMemo(
    () => session ? ({
      state,
      dispatch,
      peopleById,
      cloud,
      photos,
      saveExpense,
      session,
      currentPersonId: session.personId,
      getToken: getToken ?? null,
      requestSignOut: signOut.request,
      undo: undoTarget ? { message: `Added ${undoTarget.description}`, run: undoLastExpense } : null,
    }) : null,
    [cloud, dispatch, getToken, peopleById, photos, saveExpense, session, signOut.request, state, undoLastExpense, undoTarget],
  );
  if (!value) {
    return (
      <main className="account-loading" aria-live="polite">
        <p className="eyebrow">Private ledger</p>
        <h1>{cloudStatus === "offline" ? "Workspace unavailable offline" : cloudError ? "Could not open your workspace" : "Opening your workspace…"}</h1>
        {cloudStatus === "offline" && <p>Connect to the internet to open your ledger.</p>}
        {cloudError && <p role="alert">{cloudError}</p>}
        {cloudStatus !== "connecting" && pendingCount > 0 && (
          <p>{pendingCount === 1 ? "1 unsent change is" : `${pendingCount} unsent changes are`} still on this device. This account can sync {pendingCount === 1 ? "it" : "them"} once the ledger opens again.</p>
        )}
        <div className="account-loading-actions">
          {cloudError && cloudStatus !== "offline" && <button className="btn btn-secondary" type="button" onClick={() => void retryCloud()}>Retry</button>}
          {cloudError && signOut.request && <button className="btn btn-secondary" type="button" onClick={signOut.request}>Sign out</button>}
        </div>
        {signOut.dialog}
      </main>
    );
  }
  return <StoreContext.Provider value={value}>{children}{signOut.dialog}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error("useStore must be used inside StoreProvider");
  return value;
}
