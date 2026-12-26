# FairShare

**Live:** https://fairshare.nhihadhassan.ca · *(invitation-only — the live app opens a sign-in wall;
run it locally for a synthetic demo workspace, see below)*

FairShare is a private, invitation-only shared-expense app for small groups. It keeps money in integer cents, supports exact payer and owed-share accounting, preserves closed-group history, and includes an owner-only reconciliation workspace.

This public repository contains synthetic people, groups, expenses, statements, and receipts only. Production financial data and identity links live in private infrastructure and must never be committed.

## Product highlights

- Clerk accounts with restricted invitations and owner/member capabilities
- Group-scoped snapshots and server-validated financial mutations
- Account-scoped IndexedDB snapshots and an offline mutation outbox
- Installs to the home screen and opens without internet
- Equal, exact, percentage, share, and adjustment splits with exact cent totals
- Eight-second expense Undo with audited inverse mutations after sync
- Group discussion, expense comments, reactions, unread cursors, and free-tier safety caps
- Costs from one typed line ("Dinner 240, not Sam"), read by plain rules on the device in English and Portuguese
- Trip places: Airbnb, Booking, Google Maps, TikTok and Instagram links become stays and places with votes, a map and a list of things to do before leaving
- Browser-only Tesseract receipt OCR in English and Portuguese, also offline, with deterministic merchant, date, and total suggestions
- Brazilian extras: 10% serviço with a couvert per person, Pix and shared cash, and the official receipt page from the code on the paper
- Authenticated private receipt attachments capped at 1 MB and 1600 px, kept on the phone until they can be sent
- Simple reconciliation review plus the preserved advanced dual-ledger workspace

## Stack

| Concern | Choice |
| --- | --- |
| Framework | Vite, React, TypeScript, with Vercel Functions for the API |
| Auth | Clerk, with authorized-party validation on every financial API |
| Storage | Vercel Blob (private receipts), Upstash Redis / KV (social data) |
| Offline | A small service worker for the app itself, account-scoped IndexedDB snapshots, and a mutation outbox |
| OCR | Tesseract, running entirely in the browser |
| Money | Integer cents throughout — no floating-point arithmetic on balances |

## Local development

```sh
npm install
npm run dev
```

Without `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (or the local `VITE_` compatibility override), local development opens a synthetic owner workspace and never calls the production APIs. Production fails closed when account or private-storage configuration is missing.

## Required production configuration

- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (Vercel Clerk integration)
- `CLERK_SECRET_KEY`
- `GEMINI_API_KEY` (optional; lets each person choose to have receipt photos and place screenshots read by Google Gemini. Without it the choice is not offered. `GEMINI_MODEL` overrides the default `gemini-3.8-flash`. On Google's free service, pictures may be used to improve its products and seen by reviewers)
- `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (optional; turn on notifications. Make a pair once with `npx web-push generate-vapid-keys` and never change it, or every phone has to turn them on again)
- `SPLITWISER_CLERK_AUTHORIZED_PARTIES`
- `SPLITWISER_OWNER_USER_ID`
- `SPLITWISER_APP_URL`
- `SPLITWISER_BLOB_READ_WRITE_TOKEN`
- `KV_REST_API_URL` and `KV_REST_API_TOKEN` (Vercel Upstash integration)

Prepared but off: `LEDGER_STORE=postgres` with `DATABASE_URL` keeps the ledger and its full history in Postgres, and `LEDGER_PAUSED=1` holds saving while it moves. See `HANDOFF.md` before setting either.

Clerk's live setup must add `{"userId": "{{user.external_id || user.id}}"}` to its session token, which keeps the ledger of anyone moved from the test setup; without it nobody can sign in. `OLD_ADDRESS_CLERK_SECRET_KEY` and `NEXT_PUBLIC_OLD_ADDRESS_CLERK_PUBLISHABLE_KEY` optionally keep the earlier keys working at the old address only. See `HANDOFF.md`.

Optional, for turning something off in a hurry (see `HANDOFF.md`): `SPLITWISER_DIRECT_READS=1`, `SPLITWISER_MIN_BUILD` and `SPLITWISER_OFFLINE_APP=off`.

The Blob token must belong to the replacement private store. The app intentionally does not fall back to legacy variables.
Production uses only explicitly configured Clerk authorized-party origins. Deployment-protected previews also accept their own generated Vercel origin so isolated preview testing does not inherit production access.

## Verification

```sh
npm test
npm run build
```

Release verification must use an isolated synthetic preview workspace. Never run preview or browser tests against the production ledger.

## Security boundary

Every financial API requires a Clerk session and validates authorized parties. Members receive only groups they belong to and never receive account links or reconciliation data. Social data is independently group-authorized; Redis failure leaves financial features operational and makes discussion read-only. Receipts are delivered only through membership-checking Functions.

## Licence

Released under the [MIT License](LICENSE).
