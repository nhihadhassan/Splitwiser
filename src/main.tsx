import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { startAppShell } from "./appShell";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { legacyHashDestination } from "./routing";
import "./styles.css";
import "./cloud.css";
import "./design/fonts.css";
import "./design/postcard.css";
import { applyLook } from "./design/look";
import { startHiddenAmounts } from "./hiddenAmounts";

const legacyDestination = legacyHashDestination(
  window.location.pathname,
  window.location.search,
  window.location.hash,
);
if (legacyDestination) window.history.replaceState(null, "", legacyDestination);

applyLook();
startHiddenAmounts();
// Outside React, so a page that fails to display can still be updated.
startAppShell();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
