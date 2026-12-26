import { readerAccess } from "./_lib/access.js";
import { requireAccountId } from "./_lib/auth.js";
import { errorResponse, HttpError, json, methodNotAllowed, readJson } from "./_lib/http.js";
import { addDevice, readDevice, removeDevice } from "./_lib/push.js";
import { pushKeys } from "./_lib/pushKeys.js";

export default {
  async fetch(request: Request): Promise<Response> {
    if (!["GET", "POST", "DELETE"].includes(request.method)) return methodNotAllowed(["GET", "POST", "DELETE"]);
    try {
      const accountId = await requireAccountId(request);
      if (request.method === "DELETE") {
        const { endpoint } = await readJson<{ endpoint?: unknown }>(request, 4_000);
        if (typeof endpoint !== "string") throw new HttpError(400, "A phone is required.");
        await removeDevice(accountId, endpoint);
        return json({ ok: true });
      }
      await readerAccess(accountId);
      const keys = pushKeys();
      if (!keys) throw new HttpError(503, "Notifications are not set up.");
      if (request.method === "GET") return json({ publicKey: keys.publicKey });
      await addDevice(accountId, readDevice(await readJson<unknown>(request, 4_000)));
      return json({ ok: true }, 201);
    } catch (error) {
      return errorResponse(error, "Notifications could not be changed.");
    }
  },
};
