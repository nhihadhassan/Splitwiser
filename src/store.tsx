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
  sendMutation,
  tokenProviderFor,
  type TokenProvider,
} from "./cloud";
import { applyFinancialMutation } from "./domain";
import {
  cachedSessionFor,
  cancelQueuedExpenseCreate,
  loadOfflineAccount,
  lockOfflineAccount,
  rebaseOfflineOutbox,
  replayOfflineOutbox,
  saveOfflineAccount,
} from "./offline";
import { ensureReconciliationWorkspace, removeExpenseFromReconciliation, syncExpenseToReconciliation } from "./reconciliation";
import { seedState } from "./seed";
import { normalizeExpenseCategory } from "./utils/categories";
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
  | { type: "updateExpense"; expense: Expense }
  | { type: "updateLinkedExpense"; expense: Expense; reconciliation: ReconciliationState }
  | { type: "deleteExpense"; expenseId: string }
  | { type: "addSettlement"; settlement: Settlement }
  | { type: "deleteSettlement"; settlementId: string }
  | { type: "setTripStatus"; groupId: string; status: "open" | "closed"; reason?: string; allowUnreconciled?: boolean }
  | { type: "updateReconciliation"; reconciliation: ReconciliationState }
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

export type CloudStatus = "local" | "offline" | "connecting" | "saving" | "synced" | "error" | "conflict";

interface CloudControls {
  status: CloudStatus;
  error: string | null;
  lastSavedAt: string | null;
  pendingCount: number;
  retry: () => Promise<void>;
  refresh: () => Promise<void>;
  useCloudVersion: () => Promise<void>;
  keepLocalVersion: () => Promise<void>;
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
}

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
  /** Signs out and erases this account's data from the device. */
  onSignOut?: () => Promise<void>;
  localOnly?: boolean;
};

function isMutationAction(action: Action): action is FinancialMutation {
  return action.type !== "replace" && action.type !== "hydrate" && action.type !== "applyCommand";
}

export function StoreProvider({ children, accountId, getToken: sessionToken, onSignOut, localOnly = false }: StoreProviderProps) {
  const getToken = useMemo(
    () => sessionToken ? tokenProviderFor(accountId, sessionToken) : undefined,
    [accountId, sessionToken],
  );
  const [state, rawDispatch] = useReducer(reducer, undefined, emptyState);
  const [session, setSession] = useState<SessionProfile | null>(localOnly ? LOCAL_SESSION : null);
  const [outbox, setOutbox] = useState<MutationCommand[]>([]);
  const [bootstrapped, setBootstrapped] = useState(localOnly);
  const [cloudStatus, setCloudStatus] = useState<CloudStatus>(localOnly ? "local" : "connecting");
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [undoTarget, setUndoTarget] = useState<{ expenseId: string; commandId: string; description: string } | null>(null);
  const stateRef = useRef(state);
  const outboxRef = useRef(outbox);
  const sessionRef = useRef(session);
  const cloudRevision = useRef(0);
  const flushing = useRef(false);
  const refreshAfterFlush = useRef(false);
  const attemptedCommandId = useRef<string | null>(null);
  const connection = useRef<AbortController | null>(null);
  const pulling = useRef<AbortSignal | null>(null);
  const undoTimer = useRef<number | null>(null);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => { outboxRef.current = outbox; }, [outbox]);
  useEffect(() => { sessionRef.current = session; }, [session]);

  const adoptSnapshot = useCallback((snapshot: Awaited<ReturnType<typeof loadAuthorizedState>>, pending: MutationCommand[] = []) => {
    const normalized = normalizeState(snapshot.state);
    const hydrated = replayOfflineOutbox(normalized, pending, snapshot.session.personId);
    cloudRevision.current = snapshot.revision;
    sessionRef.current = snapshot.session;
    setSession(snapshot.session);
    stateRef.current = hydrated;
    rawDispatch({ type: "hydrate", state: hydrated });
    setLastSavedAt(snapshot.updatedAt);
    setCloudError(null);
    setCloudStatus(pending.length ? "saving" : "synced");
  }, []);

  const handleCloudError = useCallback((error: unknown) => {
    const accessDenied = error instanceof CloudSyncError && error.accessDenied;
    if (accessDenied) {
      // Hide the ledger, but never drop unsent changes: the rejection may only
      // mean an expired session or a sign-in configuration mistake.
      sessionRef.current = null;
      setSession(null);
      void lockOfflineAccount(accountId, { revision: cloudRevision.current, outbox: outboxRef.current }).catch(() => undefined);
    }
    setCloudError(error instanceof Error ? error.message : "Could not reach your private ledger.");
    setCloudStatus(error instanceof CloudSyncError && error.status === 409 && !accessDenied ? "conflict" : navigator.onLine ? "error" : "offline");
  }, [accountId]);

  // A 403 for one change can mean lost access or only that this change is not
  // allowed. Ask for the ledger again to tell them apart before hiding it.
  const handleRefusedChange = useCallback(async (refusal: CloudSyncError, provider: TokenProvider, signal: AbortSignal) => {
    try {
      const snapshot = await loadAuthorizedState(provider, signal);
      if (signal.aborted) return;
      if (snapshot.session.accountId !== accountId) throw new CloudSyncError("The workspace session changed. Open it again to continue.", 403, true);
      const visibleState = normalizeState(snapshot.state);
      sessionRef.current = snapshot.session;
      setSession(snapshot.session);
      stateRef.current = visibleState;
      rawDispatch({ type: "hydrate", state: visibleState });
      setCloudError(`${refusal.message} Your unsent changes are still on this device. Choose which version to keep.`);
      setCloudStatus("conflict");
    } catch (error) {
      if (signal.aborted) return;
      handleCloudError(error instanceof CloudSyncError && error.accessDenied
        ? error
        : new CloudSyncError(refusal.message, refusal.status, true));
    }
  }, [accountId, handleCloudError]);

  const pullFromCloud = useCallback(async (background = false, discardOutbox = false) => {
    const signal = connection.current?.signal;
    if (localOnly || !getToken || !signal || signal.aborted || pulling.current === signal || flushing.current) return;
    if (!navigator.onLine) {
      setCloudStatus((status) => status === "conflict" ? status : "offline");
      return;
    }
    const startingRevision = cloudRevision.current;
    pulling.current = signal;
    if (!background) {
      setCloudStatus("connecting");
      setCloudError(null);
    }
    try {
      const snapshot = await loadAuthorizedState(getToken, signal);
      if (signal.aborted || flushing.current || cloudRevision.current !== startingRevision) return;
      if (snapshot.session.accountId !== accountId) throw new CloudSyncError("The workspace session changed. Open it again to continue.", 403, true);
      if (discardOutbox) {
        adoptSnapshot(snapshot);
        outboxRef.current = [];
        attemptedCommandId.current = null;
        setOutbox([]);
        return;
      }
      const pending = outboxRef.current;
      if (pending.length) {
        if (snapshot.revision !== cloudRevision.current) {
          const previousSession = sessionRef.current;
          const visibleGroups = new Set(snapshot.state.groups.map((group) => group.id));
          if (!previousSession || previousSession.personId !== snapshot.session.personId
            || previousSession.role !== snapshot.session.role
            || (snapshot.session.role === "member" && stateRef.current.groups.some((group) => !visibleGroups.has(group.id)))) {
            const visibleState = normalizeState(snapshot.state);
            stateRef.current = visibleState;
            rawDispatch({ type: "hydrate", state: visibleState });
          }
          sessionRef.current = snapshot.session;
          setSession(snapshot.session);
          setCloudError("This ledger changed on another device while you had offline edits. Choose which version to keep.");
          setCloudStatus("conflict");
        } else {
          try {
            adoptSnapshot(snapshot, pending);
          } catch (error) {
            throw new CloudSyncError(error instanceof Error ? error.message : "Could not reapply the offline changes.", 409);
          }
        }
        return;
      }
      if (background && sessionRef.current && snapshot.revision === cloudRevision.current) return;
      adoptSnapshot(snapshot);
    } catch (error) {
      if (!signal.aborted) handleCloudError(error);
    } finally {
      if (pulling.current === signal) pulling.current = null;
    }
  }, [accountId, adoptSnapshot, getToken, handleCloudError, localOnly]);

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
          outboxRef.current = cached.outbox;
          setOutbox(cached.outbox);
          if (cached.state) {
            const cachedState = normalizeState(cached.state);
            stateRef.current = cachedState;
            rawDispatch({ type: "hydrate", state: cachedState });
          }
          const cachedSession = cachedSessionFor(cached, accountId);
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
  }, [accountId, localOnly, pullFromCloud]);

  useEffect(() => {
    if (localOnly || !bootstrapped) return;
    const refreshIfIdle = () => {
      if (document.visibilityState !== "visible" || cloudStatus !== "synced" || outboxRef.current.length) return;
      void pullFromCloud(true);
    };
    const reconnect = () => {
      if (cloudStatus === "conflict") return;
      if (flushing.current) {
        refreshAfterFlush.current = true;
        return;
      }
      void pullFromCloud();
    };
    const goOffline = () => setCloudStatus((status) => status === "conflict" ? status : "offline");
    window.addEventListener("focus", refreshIfIdle);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", refreshIfIdle);
    return () => {
      window.removeEventListener("focus", refreshIfIdle);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", refreshIfIdle);
    };
  }, [bootstrapped, cloudStatus, localOnly, pullFromCloud]);

  useEffect(() => {
    // The ref clears as soon as access is rejected, before this render's session does.
    if (localOnly || !bootstrapped || !session || !sessionRef.current) return;
    void saveOfflineAccount({ accountId, revision: cloudRevision.current, state, outbox, session, updatedAt: Date.now() }).catch(() => undefined);
  }, [accountId, bootstrapped, localOnly, outbox, session, state]);

  const flushOutbox = useCallback(async () => {
    const signal = connection.current?.signal;
    if (!canFlushCloudQueue({
      localOnly,
      hasTokenProvider: Boolean(getToken),
      isFlushing: flushing.current,
      pendingCount: outboxRef.current.length,
      hasSession: Boolean(sessionRef.current),
    }) || !getToken || !signal || signal.aborted || !navigator.onLine) return;
    flushing.current = true;
    let needsChoice = false;
    setCloudStatus("saving");
    setCloudError(null);
    try {
      while (!signal.aborted && navigator.onLine && outboxRef.current.length) {
        const command = outboxRef.current[0];
        attemptedCommandId.current = command.id;
        const snapshot = await sendMutation(getToken, command, signal);
        if (signal.aborted) return;
        if (snapshot.session.accountId !== accountId) throw new CloudSyncError("The workspace session changed. Open it again to continue.", 403, true);
        const pending = outboxRef.current.filter((item) => item.id !== command.id);
        adoptSnapshot(snapshot, pending);
        attemptedCommandId.current = null;
        outboxRef.current = pending;
        setOutbox(pending);
      }
      if (!signal.aborted) setCloudStatus(navigator.onLine ? "synced" : "offline");
    } catch (error) {
      const refusedChange = error instanceof CloudSyncError && error.status === 403 && !error.accessDenied;
      needsChoice = refusedChange || (error instanceof CloudSyncError && error.status === 409);
      if (signal.aborted) return;
      if (refusedChange) await handleRefusedChange(error, getToken, signal);
      else handleCloudError(error);
    } finally {
      flushing.current = false;
      if (refreshAfterFlush.current) {
        refreshAfterFlush.current = false;
        if (!signal.aborted && !needsChoice) void pullFromCloud();
      }
    }
  }, [accountId, adoptSnapshot, getToken, handleCloudError, handleRefusedChange, localOnly, pullFromCloud]);

  const autoFlushEnabled = shouldAutoFlushCloudQueue(cloudStatus);

  // The online snapshot must confirm the queue's base revision before sending.
  useEffect(() => {
    if (!autoFlushEnabled) return;
    void flushOutbox();
  }, [autoFlushEnabled, flushOutbox, outbox.length]);

  const enqueueMutation = useCallback((action: FinancialMutation, offerUndo = false) => {
    const activeSession = sessionRef.current;
    if (!activeSession) return;
    // Apply against the state from the current rendered interaction, then
    // advance the synchronous ref used by offline and undo bookkeeping. A
    // domain error thrown during reducer rendering would unmount the app.
    const nextState = applyFinancialMutation(stateRef.current, action, activeSession.personId);
    stateRef.current = nextState;
    const command: MutationCommand = {
      id: crypto.randomUUID(),
      baseRevision: cloudRevision.current + outboxRef.current.length,
      createdAt: Date.now(),
      mutation: action,
    };
    rawDispatch({ type: "hydrate", state: nextState });
    if (!localOnly) {
      const pending = [...outboxRef.current, command];
      outboxRef.current = pending;
      setOutbox(pending);
      setCloudStatus((status) => status === "synced" ? (navigator.onLine ? "saving" : "offline") : status);
    }
    if (offerUndo && action.type === "addExpense") {
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
      setUndoTarget({ expenseId: action.expense.id, commandId: command.id, description: action.expense.description });
      undoTimer.current = window.setTimeout(() => setUndoTarget(null), 8_000);
    }
  }, [localOnly]);

  const dispatch = useCallback((action: Action) => {
    if (!isMutationAction(action)) {
      rawDispatch(action);
      return;
    }
    enqueueMutation(action, action.type === "addExpense");
  }, [enqueueMutation]);

  const undoLastExpense = useCallback(() => {
    if (!undoTarget) return;
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    const pendingIndex = outboxRef.current.findIndex((command) => command.id === undoTarget.commandId);
    if (pendingIndex >= 0 && attemptedCommandId.current !== undoTarget.commandId) {
      const cancelled = cancelQueuedExpenseCreate(outboxRef.current, undoTarget.commandId);
      const pending = cancelled.commands;
      outboxRef.current = pending;
      setOutbox(pending);
      const removed = reducer(stateRef.current, { type: "deleteExpense", expenseId: undoTarget.expenseId });
      const nextState = {
        ...removed,
        financialActivity: removed.financialActivity?.filter((event) => event.entityId !== undoTarget.expenseId),
      };
      stateRef.current = nextState;
      rawDispatch({ type: "hydrate", state: nextState });
      if (!pending.length) {
        setCloudStatus((status) => status === "saving" ? (navigator.onLine ? "synced" : "offline") : status);
      }
    } else {
      enqueueMutation({ type: "deleteExpense", expenseId: undoTarget.expenseId });
    }
    setUndoTarget(null);
  }, [enqueueMutation, undoTarget]);

  const retryCloud = useCallback(async () => {
    if (sessionRef.current && outboxRef.current.length && cloudStatus !== "offline") await flushOutbox();
    else await pullFromCloud();
  }, [cloudStatus, flushOutbox, pullFromCloud]);

  const useCloudVersion = useCallback(async () => {
    await pullFromCloud(false, true);
  }, [pullFromCloud]);

  const keepLocalVersion = useCallback(async () => {
    const signal = connection.current?.signal;
    if (!getToken || !sessionRef.current || !signal || signal.aborted || !navigator.onLine || flushing.current) return;
    try {
      const snapshot = await loadAuthorizedState(getToken, signal);
      if (signal.aborted) return;
      if (snapshot.session.accountId !== accountId) throw new CloudSyncError("The workspace session changed. Open it again to continue.", 403, true);
      const rebased = rebaseOfflineOutbox(outboxRef.current, snapshot.revision);
      adoptSnapshot(snapshot, rebased);
      outboxRef.current = rebased;
      setOutbox(rebased);
      await flushOutbox();
    } catch (error) {
      if (signal.aborted) return;
      handleCloudError(error);
      setCloudStatus("conflict");
    }
  }, [accountId, adoptSnapshot, flushOutbox, getToken, handleCloudError]);

  const signOut = useGuardedSignOut(accountId, outbox.length, onSignOut);

  const peopleById = useMemo(
    () => new Map(state.people.map((p) => [p.id, p])),
    [state.people],
  );

  const cloud = useMemo<CloudControls>(
    () => ({
      status: cloudStatus,
      error: cloudError,
      lastSavedAt,
      pendingCount: outbox.length,
      retry: retryCloud,
      refresh: () => pullFromCloud(false),
      useCloudVersion,
      keepLocalVersion,
    }),
    [
      cloudError,
      cloudStatus,
      lastSavedAt,
      outbox.length,
      keepLocalVersion,
      pullFromCloud,
      retryCloud,
      useCloudVersion,
    ],
  );

  const value = useMemo(
    () => session ? ({
      state,
      dispatch,
      peopleById,
      cloud,
      session,
      currentPersonId: session.personId,
      getToken: getToken ?? null,
      requestSignOut: signOut.request,
      undo: undoTarget ? { message: `Added ${undoTarget.description}`, run: undoLastExpense } : null,
    }) : null,
    [cloud, dispatch, getToken, peopleById, session, signOut.request, state, undoLastExpense, undoTarget],
  );
  if (!value) {
    return (
      <main className="account-loading" aria-live="polite">
        <p className="eyebrow">Private ledger</p>
        <h1>{cloudStatus === "offline" ? "Workspace unavailable offline" : cloudError ? "Could not open your workspace" : "Opening your workspace…"}</h1>
        {cloudStatus === "offline" && <p>Connect to the internet to open your ledger.</p>}
        {cloudError && <p role="alert">{cloudError}</p>}
        {cloudStatus !== "connecting" && outbox.length > 0 && (
          <p>{outbox.length === 1 ? "1 unsent change is" : `${outbox.length} unsent changes are`} still on this device. This account can sync {outbox.length === 1 ? "it" : "them"} once the ledger opens again.</p>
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
