import { useEffect, useState } from "react";

const CONFETTI = ["#1f3bff", "#ffffff", "#e8245c", "#0a6b5c"];
const key = (groupId: string) => `fairshare-owing:${groupId}`;

/**
 * True once on each phone, the first time a group is seen all square after it was
 * seen owing. Everyone gets the moment, not only whoever watched the last payment.
 */
export function useAllSquare(groupId: string, owing: boolean, hasCosts: boolean): [boolean, () => void] {
  const [celebrate, setCelebrate] = useState(false);
  useEffect(() => {
    try {
      if (owing) localStorage.setItem(key(groupId), "1");
      else if (hasCosts && localStorage.getItem(key(groupId))) {
        localStorage.removeItem(key(groupId));
        setCelebrate(true);
      }
    } catch {
      // Without storage there is simply no confetti.
    }
  }, [groupId, hasCosts, owing]);
  return [celebrate, () => setCelebrate(false)];
}

export function Confetti({ onDone }: { onDone: () => void }) {
  return (
    <span className="trip-confetti" aria-hidden="true" onAnimationEnd={(event) => { if (event.target === event.currentTarget.lastChild) onDone(); }}>
      {Array.from({ length: 26 }, (_, index) => <i key={index} style={{ left: `${index * 3.9}%`, background: CONFETTI[index % 4], animationDelay: `${(index % 7) * 0.05}s` }} />)}
    </span>
  );
}
