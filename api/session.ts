import { requireAccountId, signOutEverywhere } from "./_lib/auth.js";
import { errorResponse, HttpError, json, methodNotAllowed, readJson } from "./_lib/http.js";
import { removeAllDevices } from "./_lib/push.js";
import { resolveWorkspaceSession } from "./_lib/workspace.js";

export default {
  async fetch(request: Request): Promise<Response> {
    if (!["GET", "POST"].includes(request.method)) return methodNotAllowed(["GET", "POST"]);
    try {
      const accountId = await requireAccountId(request);
      const { envelope, session } = await resolveWorkspaceSession(accountId);
      if (request.method === "GET") return json(session);
      const { signOut, keep } = await readJson<{ signOut?: unknown; keep?: unknown }>(request, 2_000);
      const own = signOut === session.personId;
      if (!own && session.role !== "owner") throw new HttpError(403, "You can only sign out your own phones.");
      const link = envelope.accountLinks.find((item) => item.personId === signOut && item.status === "active");
      if (!link) throw new HttpError(404, "This person has no account to sign out.");
      await signOutEverywhere(link.accountId, own && typeof keep === "string" ? keep : undefined);
      await removeAllDevices(link.accountId).catch(() => undefined);
      return json({ ok: true });
    } catch (error) {
      return errorResponse(error, request.method === "GET" ? "Account access is temporarily unavailable." : "That did not work. Please try again.");
    }
  },
};
