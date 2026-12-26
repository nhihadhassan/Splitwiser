import { useEffect, useRef, useState } from "react";
import { formatMoney } from "../utils/money";

const ROLL_MS = 450;

/** Counts from the old amount to the new one, so a save is felt. Screen readers hear only the result. */
export function RollingMoney({ cents, currency }: { cents: number; currency: string }) {
  const [shown, setShown] = useState(cents);
  const from = useRef(cents);

  useEffect(() => {
    const start = from.current;
    if (start === cents) return;
    if (typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches || document.visibilityState !== "visible") {
      from.current = cents;
      setShown(cents);
      return;
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const done = Math.min(1, Math.max(0, (now - began) / ROLL_MS));
      from.current = done === 1 ? cents : Math.round(start + (cents - start) * (1 - (1 - done) ** 3));
      setShown(from.current);
      if (done < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [cents]);

  return <><span aria-hidden="true">{formatMoney(shown, currency)}</span><span className="sr-only">{formatMoney(cents, currency)}</span></>;
}
