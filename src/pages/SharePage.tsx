import { Navigate, useSearchParams } from "react-router-dom";
import { homeGroup } from "../quickAdd";
import { useStore } from "../store";
import { tripLink } from "../tripViews";

/** Where Android sends a link shared to the installed app. It opens a form; nothing is saved by arriving here. */
export function SharePage() {
  const { state, currentPersonId, session } = useStore();
  const [search] = useSearchParams();
  const shared = ["title", "text", "url"].map((name) => search.get(name)?.trim()).filter(Boolean).join("\n").slice(0, 4_000);
  const trip = homeGroup(state, currentPersonId, session.accountId, true);
  return <Navigate replace to={trip && shared ? tripLink(trip.id, "places") : "/"} state={trip && shared ? { shared } : null} />;
}
