# FairShare Handoff

## Current architecture

The Vite/React client uses Clerk for invitation-only identity. Vercel Functions verify session tokens and authorized parties. A versioned `WorkspaceEnvelopeV3` is stored in a replacement private Vercel Blob store; account links, mutation IDs, revision, audit events, and receipt usage remain server-only. Upstash Redis stores social items, reactions, read cursors, and internal request counters.

The source tree contains synthetic fixtures only. Real production state must enter a release through the encrypted migration procedure, never through Git or preview fixtures.

## Critical invariants

- All money and split totals are integer cents.
- Paid totals and owed totals each equal the expense amount.
- Members receive only their groups and never reconciliation or other identity links.
- Closed groups are read-only while lifecycle history remains preserved.
- A cost entered in another currency keeps both amounts. It is split in the original currency first; home-currency cents then follow by largest remainder. The server checks that the rate gives exactly the home total and that every share is within one cent of its proportion.
- Editing a foreign cost keeps its saved rate until someone asks for another. "My card charged" stores the rate that gives exactly the charged amount.
- Mutation IDs are idempotent and writes use Blob ETag preconditions.
- Choosing Sign out clears that account's cached financial snapshot and outbox, after a warning when changes are unsent.
- A rejected request or an expired session hides and removes the cached snapshot but keeps the outbox for the same account. Nothing except a deliberate sign-out, Undo, or choosing Discard or Keep theirs for a held change may discard unsent changes.
- The app moved to `fairshare.nhihadhassan.ca`. The old Vercel address must keep opening the app, never redirect: unsent changes exist only in that address's browser storage. `MovedNotice` offers the new address there once nothing is unsent.
- A queued change is only sent with a session token that belongs to the account that made it.
- Redis failure cannot block financial reads or writes.
- Receipt OCR is local and suggestions are never saved without confirmation.

## Latest bug sweep (2026-08-23)

- Trip closure now checks the same simplified or raw repayment model shown in the group UI, includes recorded payments, and explicitly confirms when unfinished reconciliation will be locked.
- Rejected financial mutations are validated before React renders them, so form and lifecycle errors remain recoverable instead of blanking the app.
- Closed-group expenses and payments remain read-only from group and friend surfaces, and server authorization checks both the source and destination group of expense updates.
- Group edits reject reversed trip dates and preserve members who have financial history. Reopening percentage/share splits preserves their exact saved cent allocation.
- Restored offline changes restart automatically after the authenticated cloud session loads instead of remaining stuck at “Saving…” without reaching the mutation endpoint. The status dialog reports the pending count and provides clear save, retry, refresh, and conflict actions.
- Adding a cost, payment, person, or group never needs the latest ledger revision. Editing or deleting one is checked against that item's `lastChangeId`, which only an applied change may set. Deleting a group, closing or reopening a trip, and reconciliation still need the latest revision and are never moved onto a newer ledger automatically.
- A change the server refuses is held on the device with its reason, and the rest of the queue continues. Two windows of one account merge their queues in one IndexedDB transaction instead of replacing them.
- Large reconciliation mutations use a compressed transport and a bounded server decoder so statement-backed changes fit within the online save limit. Failed requests stop after one attempt instead of entering a retry loop, and the cloud dialog is portaled above every page layer with the shared focus trap.
- The verified local gate is 16 test files / 110 tests, a production build, desktop and 320 px route checks, and WCAG A/AA browser audits with zero reported violations. Signed-in production financial writes still require an authenticated owner/member verification session.

## Release sequence

1. Provision Clerk restricted sign-up, the replacement private Blob store, and a no-card Upstash Free database.
2. Configure preview variables and migrate only synthetic data to an isolated preview workspace.
3. Complete owner/member authorization, group-boundary, offline, discussion, receipt, accessibility, and mobile checks.
4. Freeze production writes and export the authoritative ledger to the encrypted backup location.
5. Migrate it into a new `WorkspaceEnvelopeV3` and compare record counts, totals, settlements, reconciliation matches, exceptions, audit events, and checksums with the preservation manifest.
6. Publish the sanitized root history to GitHub `main` with lease protection and remove remote branches that retain sensitive ancestry.
7. Deploy that exact `main` commit to production and verify signed-out denial, owner data, member scoping, expense, social, receipt, and reconciliation flows.
8. Confirm local `main`, `origin/main`, the production deployment commit, and the canonical domain agree.
9. Only then remove the legacy Blob object/token and every pre-auth deployment, and verify old API and deployment URLs expose no data.

## Operations

Social writes stop before the Upstash free allowance is endangered. Receipt metadata and storage usage are enforced server-side. Production intentionally fails closed if Clerk or the replacement private Blob token is absent. Do not restore the former fixed-key endpoint.
