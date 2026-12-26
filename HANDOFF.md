# FairShare Handoff

## Current architecture

The Vite/React client uses Clerk for invitation-only identity. Vercel Functions verify session tokens and authorized parties. A versioned `WorkspaceEnvelopeV3` is stored in a replacement private Vercel Blob store; account links, mutation IDs, revision, audit events, and receipt usage remain server-only. Upstash Redis stores social items, reactions, read cursors, internal request counters, and the latest ledger revision.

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
- Phones ask `/api/state?since=<revision>`. Redis answers "unchanged" only when its latest announced revision equals one this account was checked against in the last 11 minutes. Every ledger write goes through `writeWorkspace`, which announces the new revision before saving, so a crash costs an extra read instead of hiding a change. Phones read everything again 10 minutes after their last full read.
- A change made to the ledger outside the app (a restore, or disabling an account by hand) can take up to 11 minutes to reach phones. To make it immediate, set `SPLITWISER_DIRECT_READS=1` and redeploy. That setting also switches the quick check off if it ever misbehaves.
- `/sw.js` keeps the app itself (never `/api`, sign-in or anyone's costs) on the device so it opens without internet. It is written after each build from `pwa/worker.js`. A new version waits until someone taps Update or closes the app, and a failed download keeps the working version. The old address and dev never register it.
- When sign-in can't be reached within 3 seconds, the app opens the last account's saved ledger. Nothing is fetched or sent until sign-in confirms the same account. A "signed out" answer given while sign-in is `degraded` is not believed. If another account signs in, the earlier ledger is hidden and its unsent changes are kept. Invitation links never open a saved ledger.
- Someone removed from the ledger can still see the last copy saved on their device until that device is online again.
- Storage writes are counted over 30 days, because the free plan locks all storage at 2,000. Hourly backups stop at 1,400, photos at 1,700 and saving at 1,900. A change refused this way stays queued on the phone.
- The first save of each hour keeps the ledger as it was before that hour in `private/backups/hour-<slot>.json`. There are 336 slots (14 days of hours). A slot is replaced when a change is made in that hour of a later round, so a copy lasts at least 14 days and longer in quiet periods. A backup that fails or takes over 4 seconds is logged and never blocks a save.
- Backup downloads are for the owner only and leave out sign-in links.
- The app has two designs in one codebase. `src/design/look.ts` picks one when it is built: Postcard, or the earlier dark one with `SPLITWISER_LOOK=ledger`. Postcard styles apply only under `[data-look="postcard"]`, and `DESIGN.md` explains them. `GroupPage` and the old tabs in `Layout` belong to the earlier design only.
- `/` opens the trip that matters now (`homeGroup` in `src/quickAdd.ts`). Every balance is at `/?view=all`.
- A new cost starts as one typed line. `src/utils/quickLine.ts` reads it without a network, and the form always shows what it understood before saving. It fills in the same form state as **All details**, so both views share one path for rates, splits and saving. A line that was not saved stays in `localStorage` for that account and group until it is saved, cancelled or the person signs out.
- Stays, places and the before-you-go list are all `tripItems` in the ledger. `src/utils/sharedLink.ts` reads a pasted link on the phone and the server never opens it, so there is no photo or price from Airbnb. Links are checked with `isWebLink` when saved and again when shown.
- Votes and ticks are `setTripMarks`: they change only the sender's own mark and never clash. They wait 2.5 seconds so a run of taps is one storage write. The four trip item change types must stay supported, because phones may hold them unsent.
- A cost made from a stay keeps `tripItemId`. Removing the stay leaves the cost.
- The map (MapLibre with OpenFreeMap) and place search (Photon) load only when opened, straight from the phone, and are left out of the offline files. Neither service promises to stay up. The list works without them.
- `/share` receives links from Android's share menu. It opens a form and never saves by itself.
- Receipt OCR is local and suggestions are never saved without confirmation.
- A receipt photo never holds up its cost. It waits in its own browser database (`fairshare-photos`) and is sent once every other change is saved, then joined to the cost by an `attachReceipt` change. That change leaves `lastChangeId` alone, so it cannot clash with an edit. An edit removes a photo only by naming it in `removedReceiptId`.
- Asking to send a photo that already arrived answers `{ stored: true }`, which counts as success.
- The files in `public/tesseract` are copies from the installed packages, and `receiptReader.test.ts` fails when they differ. After updating `tesseract.js`, copy `worker.min.js`, the two `-lstm.wasm.js` cores and the `4.0.0_best_int` language files again, and change `READER_VERSION`.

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

### Turning a bad release off

Both settings need a redeploy to take effect.

- `SPLITWISER_MIN_BUILD=<YYYYMMDDHHMM>` stops versions older than that UTC build number from saving. People are asked to update and their changes stay queued. The sync status shows each device's version. Never set it higher than the build being deployed, or nobody can save.
- `SPLITWISER_OFFLINE_APP=off` publishes a worker that deletes the saved app from each device on its next online visit and removes itself. Saved ledgers and unsent changes stay. The app is then online-only.

## Moving to Clerk's live setup

- `src/accountId.ts` decides which ID data is stored under. The live setup's session token must include `{"userId": "{{user.external_id || user.id}}"}`; Clerk's import puts each person's earlier ID in `external_id`. Without the claim, live sign-ins get a 503 and phones keep what they have saved.
- Keep `SPLITWISER_OWNER_USER_ID` as it is. It stays the earlier ID.
- Live keys don't work on `vercel.app`. Set `OLD_ADDRESS_CLERK_SECRET_KEY` and `NEXT_PUBLIC_OLD_ADDRESS_CLERK_PUBLISHABLE_KEY` together to keep the earlier keys at the old address only, and remove both when nobody needs it.
- Before the release that uses the live keys, run `node scripts/check-account-move.mjs --owner-account <id>`. It only reads, and says whether everyone keeps their account.

## Moving the ledger to Postgres

Ready but not used. The ledger is still one private file. `LEDGER_STORE=postgres` with `DATABASE_URL` switches to the tables in `db/ledger.sql`, where every change is also kept for good, in order, in `fairshare.changes`. Photos and the hourly backups stay in Blob either way. Never move it while people are travelling.

`LEDGER_STORE`, `LEDGER_PAUSED` and `DATABASE_URL` each need a redeploy to take effect. With saving paused, changes wait on each phone and are sent afterwards.

1. Make a Postgres database (any host works) and set `DATABASE_URL` in Vercel and in your shell, with `BLOB_READ_WRITE_TOKEN` for the production store in your shell only. Never commit either.
2. `node scripts/ledger-database.mjs prepare --write`
3. Set `LEDGER_PAUSED=1`, redeploy, and check that saving says it is paused.
4. `node scripts/ledger-database.mjs copy` shows what would be copied. Compare the counts, then add `--write`. It reads both back and stops if they differ at all.
5. Set `LEDGER_STORE=postgres`, remove `LEDGER_PAUSED`, and redeploy. Add a small cost, and check it on a second phone.

To go back: set `LEDGER_PAUSED=1` and redeploy, run `node scripts/ledger-database.mjs back --write`, then remove `LEDGER_STORE` and `LEDGER_PAUSED` and redeploy. **Never roll back to an earlier deployment in Vercel after the move without doing this first.** It would read the old file, and the two would drift apart.

To restore a backup after the move, go back to the file, restore it as below, then run steps 3 to 5 again with `copy --replace --write`.

## Restoring a backup

Restoring replaces everyone's costs, groups and payments with an older copy. Anything saved since that copy is lost from the ledger, so download the current one first.

1. Ask everyone to stop making changes and to leave the app closed until you say so.
2. As the owner, open the sync status in the app, then Backups, and download the copy you want. If the app won't open, find `private/backups/hour-<slot>.json` in the production Blob store in Vercel. Its upload time says when it was made.
3. Set `BLOB_READ_WRITE_TOKEN` for the production store in your shell. Unset `SPLITWISER_BLOB_READ_WRITE_TOKEN`, which would be used first. Never commit either.
4. Check what would change. Nothing is written without `--write`:
   `node scripts/restore-backup.mjs --input fairshare-backup.json`
   or `node scripts/restore-backup.mjs --from private/backups/hour-012.json`
5. Compare the counts, then run the same command with `--write`. It stops if someone saved in the meantime, keeps the ledger it replaced in `private/backups/before-restore-<time>.json`, and reads the result back to check it.
6. Open the app, check the balances, then tell everyone to reload.

The restored ledger gets a newer revision, so every phone picks it up. Current sign-in links are kept, and an account whose link is disabled can't link itself again. People added since the copy was made are missing from it, so add and invite them again. Downloaded copies leave the links out: if the current ledger's links can't be read, use `--from`. Changes still waiting on a phone are sent as usual, and edits to anything that differs ask for a choice. Photos deleted since the copy was made don't come back.
