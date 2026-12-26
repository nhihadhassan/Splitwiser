import { Component, lazy, Suspense, useState, type ComponentProps, type ReactNode } from "react";

const load = () => import("./PlacesMap");
let PlacesMap = lazy(load);

/** Also after an update, whose map files have new names. */
export const keepMapCode = () => load().then((module) => module.keepMapFiles());

const MESSAGE = "The map needs internet. Everything in your list still works.";

/** The map is not kept on the phone, so without internet it cannot even be fetched. */
class MapBoundary extends Component<{ children: ReactNode; onRetry: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="places-map"><p className="places-map-status" role="status">{MESSAGE} <button type="button" className="btn btn-secondary" onClick={this.props.onRetry}>Try again</button></p></div>;
  }
}

export function DeferredMap(props: ComponentProps<typeof PlacesMap>) {
  const [attempt, setAttempt] = useState(0);
  return (
    <MapBoundary key={attempt} onRetry={() => { PlacesMap = lazy(load); setAttempt(attempt + 1); }}>
      <Suspense fallback={<div className="places-map"><p className="places-map-status" role="status">Opening the map…</p></div>}>
        <PlacesMap {...props} />
      </Suspense>
    </MapBoundary>
  );
}
