import { HttpError } from "./http.js";

/**
 * SPLITWISER_MIN_BUILD names the oldest version of the app that may save, as
 * the YYYYMMDDHHMM number its sync status shows. Set it when a release turns
 * out to be bad; phones on anything older are told to update.
 */
function minimumBuild(): number {
  const build = Number(process.env.SPLITWISER_MIN_BUILD);
  return Number.isSafeInteger(build) && build > 0 ? build : 0;
}

export function versionHeaders(): Record<string, string> {
  const build = minimumBuild();
  return build ? { "X-FairShare-Minimum": String(build) } : {};
}

/** Versions from before this existed send no number, and count as older. */
export function requireAcceptedBuild(request: Request): void {
  if (Number(request.headers.get("X-FairShare-Build") ?? 0) >= minimumBuild()) return;
  throw new HttpError(426, "This version of FairShare is out of date. Reload it to keep saving. Your changes stay on this device.");
}
