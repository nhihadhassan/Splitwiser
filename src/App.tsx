import { ClerkProvider, SignIn, useAuth, useClerk } from "@clerk/react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { accountIdFrom } from "./accountId";
import { clearOfflineAccount, lastAccount, lockOfflineAccount, rememberAccount } from "./offline";
import { useAmountsHidden } from "./hiddenAmounts";
import { removeAllAreas } from "./mapArea";
import { checkNotifications, turnNotificationsOff } from "./notifications";
import { signInKey } from "./signInKey";
import { StoreProvider, useStore } from "./store";
import { Layout } from "./components/Layout";
import { MovedNotice } from "./components/MovedNotice";
import { SiteFooter } from "./components/SiteFooter";
import { TripScene } from "./components/TripScene";
import { turnLockOff } from "./appLock";
import { AppLock } from "./components/AppLock";
import { UpdateNotice } from "./components/UpdateNotice";
import { POSTCARD } from "./design/look";
import { SCENE_COLOR } from "./design/scenes";
import { Dashboard } from "./pages/Dashboard";
import { HomePage } from "./pages/HomePage";
import { SharePage } from "./pages/SharePage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PRODUCT_ROUTE_PATHS, resolveRouteTitle, type RouteTitleContext } from "./routing";

const GroupsPage = lazy(() => import("./pages/GroupsPage").then((module) => ({ default: module.GroupsPage })));
const GroupPage = lazy(() => import("./pages/GroupPage").then((module) => ({ default: module.GroupPage })));
const TripPage = lazy(() => import("./pages/TripPage").then((module) => ({ default: module.TripPage })));
const FriendPage = lazy(() => import("./pages/FriendPage").then((module) => ({ default: module.FriendPage })));
const ActivityPage = lazy(() => import("./pages/ActivityPage").then((module) => ({ default: module.ActivityPage })));
const ReconciliationPage = lazy(() => import("./pages/ReconciliationPage").then((module) => ({ default: module.ReconciliationPage })));

function DocumentTitle({ context }: { context: RouteTitleContext }) {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = resolveRouteTitle(pathname, context);
  }, [context, pathname]);
  return null;
}

function RouteLoading() {
  return (
    <main className="pane route-loading" aria-busy="true" aria-live="polite">
      <span className="route-loading-line route-loading-title" />
      <span className="route-loading-line" />
      <span className="route-loading-line route-loading-short" />
      <span className="sr-only">Opening page…</span>
    </main>
  );
}

function LazyPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<RouteLoading />}>{children}</Suspense>;
}

function PrivateTitle() {
  const { state } = useStore();
  const groupNames = useMemo(
    () => new Map(state.groups.map((group) => [group.id, group.name])),
    [state.groups],
  );
  const friendNames = useMemo(
    () => new Map(state.people.map((person) => [person.id, person.name])),
    [state.people],
  );
  const context = useMemo<RouteTitleContext>(
    () => ({ authState: "signed-in", groupNames, friendNames }),
    [friendNames, groupNames],
  );
  return <DocumentTitle context={context} />;
}

function ProductRoutes() {
  return (
    <>
      <PrivateTitle />
      <AppLock />
      {/* Redraws every amount at once when they are hidden or shown. */}
      <Routes key={String(useAmountsHidden())}>
        <Route element={<Layout />}>
          <Route path="/" element={POSTCARD ? <HomePage /> : <Dashboard />} />
          <Route path="/activity" element={<LazyPage><ActivityPage /></LazyPage>} />
          <Route path="/all" element={<Navigate to="/activity?type=expense" replace />} />
          <Route path="/groups" element={<LazyPage><GroupsPage /></LazyPage>} />
          <Route path="/groups/:groupId" element={<LazyPage>{POSTCARD ? <TripPage /> : <GroupPage />}</LazyPage>} />
          <Route path="/share" element={POSTCARD ? <SharePage /> : <Navigate to="/" replace />} />
          <Route path="/friends/:friendId" element={<LazyPage><FriendPage /></LazyPage>} />
          <Route path="/settlements" element={<Navigate to="/?view=all&settle=1" replace />} />
          <Route path="/reconciliation" element={<LazyPage><ReconciliationPage /></LazyPage>} />
        </Route>
        <Route path="/join/*" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}

function AuthShell({ joining = false }: { joining?: boolean }) {
  return (
    <div className="auth-page">
      <main className="auth-shell">
        <UpdateNotice />
        {/* An invitation is finished where it was opened; the notice follows once signed in. */}
        {!joining && <MovedNotice signedIn={false} />}
        <section className="auth-intro" aria-labelledby="auth-title">
          {POSTCARD && <div className="auth-poster" style={{ backgroundColor: SCENE_COLOR.beach }}><TripScene scene="beach" /></div>}
          <p className="eyebrow">Private shared ledger</p>
          <h1 id="auth-title">{joining ? "You’re invited to FairShare." : "Settle the trip, keep the friendship."}</h1>
          <p>{joining ? "Sign in or create your account. Your invitation securely connects it to the person your host selected, then you’ll see the shared trips you belong to." : "FairShare is invitation-only. Sign in with the account that received your invitation."}</p>
          {joining && <p className="muted-copy">One account belongs to one person. The invitation expires after seven days.</p>}
        </section>
        <div>
          {joining
            ? <SignIn routing="path" path="/join" />
            : <SignIn routing="hash" />}
          <p className="auth-legal"><a href="/privacy.html">Privacy</a><a href="/terms.html">Terms</a></p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

function SignedOutRoutes() {
  const titleContext = useMemo<RouteTitleContext>(() => ({ authState: "signed-out" }), []);
  return (
    <>
      <DocumentTitle context={titleContext} />
      <Routes>
        <Route path="/join/*" element={<AuthShell joining />} />
        {PRODUCT_ROUTE_PATHS.map((path) => <Route key={path} path={path} element={<AuthShell />} />)}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}

/** How long to wait for sign-in before opening what is saved on the device. */
const SIGN_IN_WAIT_MS = 3_000;
const SIGN_IN_RETRY_MS = 5_000;

/** The sign-in library gives up after one failed start. Start it again once there is internet. */
function useSignInRetry(status: string | undefined) {
  const clerk = useClerk();
  useEffect(() => {
    if (status !== "error") return;
    let timer = 0;
    let live = true;
    const next = () => { timer = window.setTimeout(retry, SIGN_IN_RETRY_MS); };
    const retry = async () => {
      if (navigator.onLine) {
        // Its loader otherwise waits on the script that already failed.
        if (!("Clerk" in window)) document.querySelector("script[data-clerk-js-script]")?.remove();
        document.querySelector("script[data-clerk-ui-script]")?.remove();
        await (clerk as { getEntryChunks?: () => Promise<void> }).getEntryChunks?.();
      }
      if (live) next();
    };
    next();
    return () => { live = false; window.clearTimeout(timer); };
  }, [clerk, status]);
}

export function AuthenticatedProduct() {
  const { isLoaded, isSignedIn, userId: clerkId, sessionClaims, sessionId, getToken, signOut } = useAuth();
  const { status } = useClerk();
  const { pathname } = useLocation();
  const previousAccount = useRef<string | null>(null);
  const signingOut = useRef<string | null>(null);
  const loadingContext = useMemo<RouteTitleContext>(() => ({ authState: "loading" }), []);
  const [gaveUp, setGaveUp] = useState(() => !navigator.onLine);
  useSignInRetry(status);

  // The token can be missing for a moment while it is renewed, so the answer is kept for the session.
  const identified = useRef<{ sessionId: string; accountId: string } | null>(null);
  const foundId = isLoaded && isSignedIn ? accountIdFrom(sessionClaims ?? { sub: clerkId }, signInKey()) : null;
  if (foundId && sessionId) identified.current = { sessionId, accountId: foundId };
  const userId = foundId ?? (isSignedIn && identified.current?.sessionId === sessionId ? identified.current.accountId : null);

  const signedIn = Boolean(isLoaded && isSignedIn && userId);
  // Without internet the library can say "signed out" just because it could not
  // ask. Believing that would delete the saved ledger.
  const signedOut = Boolean(isLoaded && !isSignedIn && status !== "degraded");
  const unsure = !signedIn && !signedOut;

  useEffect(() => {
    if (!unsure || gaveUp) return;
    if (status === "error" || status === "degraded") { setGaveUp(true); return; }
    const giveUp = () => setGaveUp(true);
    const timer = window.setTimeout(giveUp, SIGN_IN_WAIT_MS);
    window.addEventListener("offline", giveUp);
    return () => { window.clearTimeout(timer); window.removeEventListener("offline", giveUp); };
  }, [gaveUp, status, unsure]);

  useEffect(() => {
    if (signedIn && userId) {
      const last = lastAccount();
      // Someone else signed in: hide the ledger that was here, keep its unsent changes.
      if (last && last !== userId) void lockOfflineAccount(last).catch(() => undefined);
      previousAccount.current = userId;
      if (signingOut.current !== userId) rememberAccount(userId);
      return;
    }
    if (!signedOut) return;
    const accountId = previousAccount.current ?? lastAccount();
    if (!accountId) return;
    previousAccount.current = null;
    // A session can also end by expiring. Only a sign-out chosen here may
    // delete unsent changes; otherwise they wait for this account to return.
    const forget = signingOut.current === accountId ? clearOfflineAccount : lockOfflineAccount;
    void forget(accountId).catch(() => undefined);
  }, [signedIn, signedOut, userId]);

  const signOutAndForget = useCallback(async () => {
    if (!userId) return;
    signingOut.current = userId;
    try {
      await turnNotificationsOff(getToken).catch(() => undefined);
      await signOut(sessionId ? { sessionId } : undefined);
      rememberAccount(null);
      turnLockOff(userId);
      await removeAllAreas().catch(() => undefined);
      await clearOfflineAccount(userId).catch(() => undefined);
    } finally {
      signingOut.current = null;
    }
  }, [getToken, sessionId, signOut, userId]);

  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;
  const getSessionToken = useCallback(async () => {
    // Before sign-in has started, the library would leave this waiting forever.
    if (!signedInRef.current) throw new Error("Connect to the internet to do this.");
    return getToken();
  }, [getToken]);

  useEffect(() => {
    if (signedIn && userId) void checkNotifications(userId, getSessionToken).catch(() => undefined);
  }, [getSessionToken, signedIn, userId]);

  if (signedOut) return <SignedOutRoutes />;
  // An invitation needs sign-in, so it never opens someone's saved ledger.
  const accountId = signedIn ? userId : gaveUp && !/^\/join(?:\/|$)/.test(pathname) ? lastAccount() : null;
  if (!accountId) {
    return (
      <>
        <DocumentTitle context={loadingContext} />
        <main className="account-loading">
          {gaveUp ? (
            <>
              <h1>Can’t reach sign-in yet</h1>
              <p>Check your internet connection. FairShare opens without internet once you’ve signed in on this device.</p>
              <div className="account-loading-actions">
                <button className="btn btn-secondary" type="button" onClick={() => window.location.reload()}>Try again</button>
              </div>
            </>
          ) : <p>Opening FairShare…</p>}
        </main>
      </>
    );
  }
  return (
    <StoreProvider key={accountId} accountId={accountId} signedIn={signedIn} getToken={getSessionToken} onSignOut={signOutAndForget}>
      <ProductRoutes />
    </StoreProvider>
  );
}

function ClerkProduct({ publishableKey }: { publishableKey: string }) {
  const navigate = useNavigate();
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      afterSignOutUrl="/"
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
      signInFallbackRedirectUrl="/"
      signUpFallbackRedirectUrl="/"
    >
      <AuthenticatedProduct />
    </ClerkProvider>
  );
}

export default function App() {
  const publishableKey = signInKey();
  if (!publishableKey) {
    if (import.meta.env.PROD) {
      return (
        <main className="account-loading" role="alert">
          <p className="eyebrow">Private ledger</p>
          <h1>Account access is not configured.</h1>
          <p>No financial data is available until the private account service is connected.</p>
        </main>
      );
    }
    return <StoreProvider accountId="local-owner" localOnly><ProductRoutes /></StoreProvider>;
  }
  return <ClerkProduct publishableKey={publishableKey} />;
}
