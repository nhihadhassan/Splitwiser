import { addProtocol, LngLatBounds, Map as MapView, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExpenseCategory } from "../types";
import { keptAs, MAP_CODE_CACHE, styleUrl } from "../mapArea";
import { CategoryIcon } from "./Icons";

setWorkerUrl(workerUrl);

const KEPT = "kept://";
/** The newest description of the map when there is internet; a saved copy of anything otherwise. */
addProtocol("kept", async ({ url, type }, { signal }) => {
  const address = url.slice(KEPT.length);
  const saved = () => (typeof caches === "undefined" ? undefined : caches.match(keptAs(address)));
  const changes = /\/(?:styles\/[^/]+|planet)$/.test(address);
  let response = changes && navigator.onLine ? undefined : await saved();
  if (!response) {
    try {
      response = await fetch(address, { signal });
      if (!response.ok) throw new Error(`The map answered ${response.status}.`);
    } catch (error) {
      response = changes ? await saved() : undefined;
      if (!response) throw error;
    }
  }
  return { data: type === "json" ? await response.json() : await response.arrayBuffer() };
});

/** The map's own files are too big for every phone, so only one that saved a map keeps them. */
export async function keepMapFiles(): Promise<void> {
  const loaded = [
    import.meta.url,
    new URL(workerUrl, location.href).href,
    ...Array.from(document.querySelectorAll<HTMLLinkElement>("link[href]"), (link) => link.href),
    ...performance.getEntriesByType("resource").map((entry) => entry.name),
  ];
  const paths = new Set(loaded.map((address) => new URL(address)).filter((address) => address.origin === location.origin && /^\/assets\/(?:PlacesMap|maplibre)/.test(address.pathname)).map((address) => address.pathname));
  const cache = await caches.open(MAP_CODE_CACHE);
  for (const path of paths) if (!await cache.match(path)) await cache.add(path);
  for (const old of await cache.keys()) if (!paths.has(new URL(old.url).pathname)) await cache.delete(old);
}

export interface MapPin {
  id: string;
  title: string;
  category: ExpenseCategory;
  stay?: boolean;
  lat: number;
  lng: number;
}

type Position = { lat: number; lng: number };

const LOAD_MS = 12_000;

/** Turns until it is touched, and not at all when the phone asks for less motion. */
function turnSlowly(view: MapView): number {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const step = () => { const { lat, lng } = view.getCenter(); view.easeTo({ center: [lng + 6, lat], duration: 1_000, easing: (part) => part }); };
  const timer = window.setInterval(step, 1_000);
  for (const event of ["mousedown", "touchstart", "wheel"] as const) view.once(event, () => { window.clearInterval(timer); view.stop(); });
  view.getContainer().addEventListener("focusin", () => { window.clearInterval(timer); view.stop(); }, { once: true });
  return timer;
}

/** Pins to tap, or with `onMove` one spot to choose by moving the map under it. */
export default function PlacesMap({ pins, me, start, globe = false, onPin, onMove }: { globe?: boolean; pins: MapPin[]; me?: Position; start?: Position; onPin?: (id: string) => void; onMove?: (position: Position) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const map = useRef<MapView | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [places, setPlaces] = useState<Array<{ pin: MapPin; element: HTMLElement }>>([]);
  const moved = useRef(onMove);
  moved.current = onMove;

  useEffect(() => {
    let view: MapView;
    try {
      view = new MapView({
        container: frame.current!,
        transformRequest: (url) => ({ url: url.startsWith("https://tiles.openfreemap.org/") ? KEPT + url : url }),
        style: styleUrl(window.matchMedia("(prefers-color-scheme: dark)").matches),
        center: start ? [start.lng, start.lat] : [0, 15],
        zoom: start ? 14 : 1,
        attributionControl: { compact: false },
        dragRotate: false,
        pitchWithRotate: false,
        // One finger keeps scrolling the page past a map that is only being looked at.
        cooperativeGestures: !onMove && !globe,
      });
    } catch {
      setStatus("failed");
      return;
    }
    map.current = view;
    view.touchZoomRotate.disableRotation();
    view.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const giveUp = window.setTimeout(() => setStatus((now) => (now === "loading" ? "failed" : now)), LOAD_MS);
    let spin = 0;
    view.once("load", () => { window.clearTimeout(giveUp); setStatus("ready"); if (globe) spin = turnSlowly(view); });
    if (globe) view.once("style.load", () => view.setProjection({ type: "globe" }));
    // Single tiles may fail while moving about; only a map that never opened is a failure.
    view.on("error", () => { if (!view.isStyleLoaded() && !navigator.onLine) setStatus((now) => (now === "loading" ? "failed" : now)); });
    view.on("moveend", () => {
      const { lat, lng } = view.getCenter().wrap();
      moved.current?.({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    });
    return () => { window.clearTimeout(giveUp); window.clearInterval(spin); map.current = null; view.remove(); };
    // The map is made once; moving it afterwards is done below.
  }, []);

  const key = JSON.stringify(pins.map(({ id, lat, lng, category, title }) => [id, lat, lng, category, title]));
  useEffect(() => {
    const view = map.current;
    if (!view) return;
    const made = pins.map((pin) => {
      const element = document.createElement("div");
      return { pin, element, marker: new Marker({ element, anchor: "bottom" }).setLngLat([pin.lng, pin.lat]).addTo(view) };
    });
    setPlaces(made);
    if (made.length && globe) view.jumpTo({ center: [pins[0].lng, Math.max(-40, Math.min(40, pins[0].lat))], zoom: 1.3 });
    else if (made.length && !onMove) {
      const bounds = pins.reduce((all, pin) => all.extend([pin.lng, pin.lat]), new LngLatBounds());
      view.fitBounds(bounds, { padding: { top: 70, bottom: 40, left: 50, right: 50 }, maxZoom: 14, animate: false });
    }
    return () => { for (const { marker } of made) marker.remove(); };
    // `key` holds everything about the pins that shows.
  }, [key]);

  useEffect(() => {
    const view = map.current;
    if (!view || !me) return;
    const dot = document.createElement("div");
    dot.className = "map-me";
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", "You are here");
    const marker = new Marker({ element: dot }).setLngLat([me.lng, me.lat]).addTo(view);
    return () => { marker.remove(); };
  }, [me]);

  useEffect(() => {
    if (start) map.current?.jumpTo({ center: [start.lng, start.lat], zoom: Math.max(map.current.getZoom(), 14) });
  }, [start]);

  return (
    <div className={`places-map ${onMove ? "places-map-choose" : globe ? "places-map-globe" : ""}`} role="region" aria-label={onMove ? "Move the map to choose the spot" : globe ? "Globe with your trips" : "Map of saved places"}>
      <div ref={frame} className="places-map-frame" />
      {places.map(({ pin, element }) => createPortal(
        <button type="button" className={`map-pin ${pin.stay ? "map-pin-stay" : ""}`} aria-label={pin.title} title={pin.title} onClick={() => onPin?.(pin.id)}><CategoryIcon category={pin.category} size={20} /></button>,
        element, pin.id,
      ))}
      {onMove && status !== "failed" && <span className="map-cross" aria-hidden="true"><svg viewBox="0 0 32 40"><path d="M16 39C10 30 3 24 3 15a13 13 0 0 1 26 0c0 9-7 15-13 24Z" /><circle cx="16" cy="15" r="5" /></svg></span>}
      {status !== "ready" && <p className="places-map-status" role="status">{status === "loading" ? "Opening the map…" : navigator.onLine ? "The map did not open. Everything in your list still works." : "The map needs internet. Everything in your list still works."}</p>}
    </div>
  );
}
