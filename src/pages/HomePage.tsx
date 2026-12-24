import { Navigate, useSearchParams } from "react-router-dom";
import { homeGroup } from "../quickAdd";
import { useStore } from "../store";
import { tripLink } from "../tripViews";
import { Dashboard } from "./Dashboard";

/** The start page: the trip that matters now, or every balance when asked for or when there is no trip. */
export function HomePage() {
  const { state, currentPersonId, session } = useStore();
  const [search] = useSearchParams();
  const group = homeGroup(state, currentPersonId, session.accountId);
  if (!group || search.get("view") === "all" || search.has("settle")) return <Dashboard />;
  return <Navigate to={tripLink(group.id)} replace />;
}
