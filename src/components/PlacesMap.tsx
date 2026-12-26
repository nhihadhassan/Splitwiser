import { LngLatBounds, Map as MapView, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExpenseCategory } from "../types";
import { CategoryIcon } from "./Icons";

setWorkerUrl(workerUrl);

export interface MapPin {
  id: string;
  title: string;
  category: ExpenseCategory;
  stay?: boolean;
  lat: number;
  lng: number;
}

type Position = { lat: number; lng: number };

const styleFor = (dark: boolean) => `https://tiles.openfreemap.org/styles/${dark ? "dark" : "liberty"}`;
const LOAD_MS = 12_000;

/** Pins to tap, or with `onMove` one spot to choose by moving the map under it. */
export default function PlacesMap({ pins, start, onPin, onMove }: { pins: MapPin[]; start?: Position; onPin?: (id: string) => void; onMove?: (position: Position) => void }) {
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
        style: styleFor(window.matchMedia("(prefers-color-scheme: dark)").matches),
        center: start ? [start.lng, start.lat] : [0, 15],
        zoom: start ? 14 : 1,
        attributionControl: { compact: false },
        dragRotate: false,
        pitchWithRotate: false,
        // One finger keeps scrolling the page past a map that is only being looked at.
        cooperativeGestures: !onMove,
      });
    } catch {
      setStatus("failed");
      return;
    }
    map.current = view;
    view.touchZoomRotate.disableRotation();
    view.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const giveUp = window.setTimeout(() => setStatus((now) => (now === "loading" ? "failed" : now)), LOAD_MS);
    view.once("load", () => { window.clearTimeout(giveUp); setStatus("ready"); });
    // Single tiles may fail while moving about; only a map that never opened is a failure.
    view.on("error", () => { if (!view.isStyleLoaded() && !navigator.onLine) setStatus((now) => (now === "loading" ? "failed" : now)); });
    view.on("moveend", () => {
      const { lat, lng } = view.getCenter().wrap();
      moved.current?.({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    });
    return () => { window.clearTimeout(giveUp); map.current = null; view.remove(); };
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
    if (made.length && !onMove) {
      const bounds = pins.reduce((all, pin) => all.extend([pin.lng, pin.lat]), new LngLatBounds());
      view.fitBounds(bounds, { padding: { top: 70, bottom: 40, left: 50, right: 50 }, maxZoom: 14, animate: false });
    }
    return () => { for (const { marker } of made) marker.remove(); };
    // `key` holds everything about the pins that shows.
  }, [key]);

  useEffect(() => {
    if (start) map.current?.jumpTo({ center: [start.lng, start.lat], zoom: Math.max(map.current.getZoom(), 14) });
  }, [start]);

  return (
    <div className={`places-map ${onMove ? "places-map-choose" : ""}`} role="region" aria-label={onMove ? "Move the map to choose the spot" : "Map of saved places"}>
      <div ref={frame} className="places-map-frame" />
      {places.map(({ pin, element }) => createPortal(
        <button type="button" className={`map-pin ${pin.stay ? "map-pin-stay" : ""}`} aria-label={pin.title} title={pin.title} onClick={() => onPin?.(pin.id)}><CategoryIcon category={pin.category} size={20} /></button>,
        element, pin.id,
      ))}
      {onMove && status !== "failed" && <span className="map-cross" aria-hidden="true"><svg viewBox="0 0 32 40"><path d="M16 39C10 30 3 24 3 15a13 13 0 0 1 26 0c0 9-7 15-13 24Z" /><circle cx="16" cy="15" r="5" /></svg></span>}
      {status !== "ready" && <p className="places-map-status" role="status">{status === "loading" ? "Opening the map…" : "The map needs internet. Everything in your list still works."}</p>}
    </div>
  );
}
