import { requireAccountId, clerkClient } from "./_lib/auth.js";
import { errorResponse, HttpError, json, methodNotAllowed, readJson } from "./_lib/http.js";
import { resolveWorkspaceSession } from "./_lib/workspace.js";

type InvitationRequest = { email?: string; personId?: string };

/** Clerk's largest page, far above what a private workspace can reach. */
const MAX_INVITATIONS = 500;

async function pendingInvitations() {
  const { data } = await clerkClient().invitations.getInvitationList({ status: "pending", limit: MAX_INVITATIONS });
  return data.flatMap((invitation) => {
    const personId = invitation.publicMetadata?.splitwiserPersonId;
    return typeof personId === "string" ? [{ id: invitation.id, emailAddress: invitation.emailAddress, personId }] : [];
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (!["GET", "POST", "DELETE"].includes(request.method)) return methodNotAllowed(["GET", "POST", "DELETE"]);
    try {
      const accountId = await requireAccountId(request);
      const { envelope, session } = await resolveWorkspaceSession(accountId);
      if (!session.capabilities.manageInvites) throw new HttpError(403, "Only the owner can invite people.");
      if (request.method === "GET") return json({ invitations: await pendingInvitations() });
      if (request.method === "DELETE") {
        const { id } = await readJson<{ id?: string }>(request, 16_000);
        const invitation = (await pendingInvitations()).find((item) => item.id === id);
        if (!invitation) throw new HttpError(404, "That invitation was already used, cancelled or has expired.");
        await clerkClient().invitations.revokeInvitation(invitation.id);
        return json({ id: invitation.id, status: "revoked" });
      }
      const body = await readJson<InvitationRequest>(request, 16_000);
      const email = body.email?.trim().toLowerCase();
      const personId = body.personId?.trim();
      if (!email || !/^\S+@\S+\.\S+$/.test(email) || !personId) throw new HttpError(400, "Choose a person and enter a valid email address.");
      const person = envelope.state.people.find((item) => item.id === personId);
      if (!person) throw new HttpError(404, "Person was not found.");
      if (person.id === envelope.ownerPersonId) throw new HttpError(409, "The owner account is configured separately.");
      if (envelope.accountLinks.some((link) => link.personId === person.id && link.status === "active")) {
        throw new HttpError(409, "This person has already claimed an account.");
      }
      const appUrl = process.env.VERCEL_ENV === "production"
        ? process.env.SPLITWISER_APP_URL?.trim() || "https://splitwiser-xi.vercel.app"
        : new URL(request.url).origin;
      const redirectUrl = `${appUrl.replace(/\/$/, "")}/join`;
      // One live invitation per person: sending to the right address has to stop
      // a mistyped one from still being able to claim their account.
      for (const earlier of await pendingInvitations()) {
        if (earlier.personId === person.id) await clerkClient().invitations.revokeInvitation(earlier.id);
      }
      const invitation = await clerkClient().invitations.createInvitation({
        emailAddress: email,
        expiresInDays: 7,
        notify: true,
        redirectUrl,
        publicMetadata: { splitwiserPersonId: person.id },
      });
      return json({ id: invitation.id, status: invitation.status, emailAddress: invitation.emailAddress }, 201);
    } catch (error) {
      return errorResponse(error, "The invitation could not be sent.");
    }
  },
};
