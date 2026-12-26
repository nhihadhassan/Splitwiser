import { useEffect, useRef, useState } from "react";
import { removeArea, saveArea, savedAreas, spotsKey, type Spot } from "../mapArea";
import { keepMapCode } from "./DeferredMap";

/** Keeps the streets around a trip's places on the phone. */
export function SaveMapArea({ groupId, spots }: { groupId: string; spots: Spot[] }) {
  const [area, setArea] = useState(() => savedAreas()[groupId]);
  const [share, setShare] = useState<number | null>(null);
  const [error, setError] = useState("");
  const work = useRef<AbortController | null>(null);
  useEffect(() => () => work.current?.abort(), []);
  if (typeof caches === "undefined") return null;
  const current = area?.spots === spotsKey(spots);

  async function save() {
    work.current = new AbortController();
    const { signal } = work.current;
    setShare(0);
    setError("");
    try {
      await keepMapCode();
      setArea(await saveArea(groupId, spots, setShare, signal));
    } catch {
      if (!signal.aborted) setError(navigator.onLine ? "The map could not be saved. Your phone may be low on space." : "Saving the map needs internet.");
    } finally {
      if (!signal.aborted) setShare(null);
    }
  }

  return (
    <div className="save-map">
      {share !== null
        ? <p role="status">Saving the map, {Math.round(share * 100)}%. Keep this open.</p>
        : area && <p>Saved on this phone, {Math.max(1, Math.round(area.bytes / 1_000_000))} MB.{current ? " It opens without internet." : " You have added places since."}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {share === null && !current && <button type="button" className="btn btn-secondary" onClick={() => void save()}>{area ? "Save the new places too" : "Save this map for offline"}</button>}
      {share === null && area && <button type="button" className="btn btn-secondary" onClick={() => void removeArea(groupId).then(() => setArea(undefined as never))}>Remove it</button>}
    </div>
  );
}
