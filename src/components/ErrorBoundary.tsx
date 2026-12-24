import { Component, type ErrorInfo, type ReactNode } from "react";
import { openNewestVersion } from "../appShell";

/** Replaces a blank page with a way back when something fails to display. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("FairShare could not display this page.", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main style={{ maxWidth: 420, margin: "20vh auto", padding: 24, textAlign: "center" }} role="alert">
        <h1>Something went wrong</h1>
        <p>This page could not be shown. Changes waiting to be saved stay on this device.</p>
        <button type="button" className="btn btn-primary" onClick={() => void openNewestVersion()}>Reload</button>
      </main>
    );
  }
}
