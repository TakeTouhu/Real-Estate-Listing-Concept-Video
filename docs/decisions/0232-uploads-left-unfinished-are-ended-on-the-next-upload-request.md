# ADR-0232 — Uploads left unfinished are ended on the next upload request

Status: Accepted (PT-12a2, 2026-12-09). The CTO's decisions for PT-12
to PT-13c of 2026-12-09, calls C-2 to C-7, and the product owner's
answers to Q1 and Q2 of the same day. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. One
setting and one customer-visible text are added; no migration, route,
response or audit action changes, and CI still runs 13 checks.

Builds on: ADR-0054 Decision 7 (no scheduler), ADR-0163 (the scan
inside the request), ADR-0165 (Retry completes a `FAILED` photo),
ADR-0198 and ADR-0199 (the usage read and its index), ADR-0200 (writes
admitted under the organization's lock), ADR-0202 (Delete), ADR-0204
Decision 4 (viewing writes nothing), ADR-0211 (a scanner outage keeps
the original), ADR-0222 (log lines by code and id) and ADR-0231 (every
write of the upload path checks the row's stamp).

## Context

A photo whose request ended between two writes of the upload path (a
crash, an out-of-memory kill, a write that threw) stays `UPLOADED`,
`SCANNING` or `PROCESSING` for good, and a photo whose tab closed
before its file was sent stays `PENDING_UPLOAD`. Each holds one of its
Property's places and its declared size of the organization's storage
until a member deletes it (ADR-0202), and Complete and Retry refuse
the `UPLOADED`, `SCANNING` and `PROCESSING` ones. A full Property or a
full organization then has its file picker off. Nothing may sweep for
such rows, and no cron, timer or loop may be added without explicit
authorization (ADR-0054 Decision 7, and the rule of `CLAUDE.md` on
them).

## Decision 1 — The owner's answers of 2026-12-09

On 2026-12-09 at 01:41:52Z the product owner answered card 1 with the
recommended defaults:

- **Q1.** An upload left unfinished for 15 minutes counts as given
  up. `UPLOAD_ABANDONED_AFTER_SECONDS` defaults to 900.
- **Q2.** `UPLOADED` and `SCANNING` are covered with the existing
  text, "Malware scan could not be completed"; `PENDING_UPLOAD` is
  covered with a new customer-visible text, "Upload did not finish".
  `PROCESSING` is not covered.

The answers came before PT-12a2 was built, so PT-12a4 is folded into
this milestone and not opened (the CTO's note of the same day).

## Decision 2 — Only the three upload requests end them (C-2)

`requestUpload`, `completeUpload` and `retryUpload` end the
organization's stale rows after their own authorization and before
their first read, for the whole organization, since each admits
against the organization's storage and a stuck row anywhere refuses
it. A request refused its permission ends nothing. `list`, the storage
notice, the Units figure and every page render write nothing
(ADR-0204 Decision 4, the owner's Q13). The cost, accepted by the CTO:
a Property whose places are all held by stuck rows, or an organization
full only because of them, keeps its picker off until a member deletes
one or any upload request elsewhere in the organization runs. Nothing
the write finds reaches a response.

## Decision 3 — One transaction (C-3)

The update and one `asset.failed` entry per photo it ended commit
together, in one READ COMMITTED transaction: actor `null` (a system
act; the member whose request found it may not even reach its
Property), metadata `{ reason, abandonedFrom }`. After the commit, one
warning per photo, code `UPLOAD_ABANDONED` and the asset's id alone
(ADR-0222). A failure of either write takes both back and fails the
upload request that ran it.

## Decision 4 — The statement (C-4)

One tagged `$queryRaw` statement, `abandonStale` in the repository:

- the states and their texts are bound from `ABANDONED_UPLOAD_REASONS`,
  never written into the text;
- the age is compared with `now() AT TIME ZONE 'UTC'`, the database's
  clock in the column's own zone, and the row's new `updatedAt` is the
  same value: no `Date` is sent, so the session's time zone changes
  nothing and every web instance compares against one clock;
- a row whose deletion is requested is left, and so is a row of a
  deleted Property, as the usage read leaves them (ADR-0198);
- the rows are selected `ORDER BY id` and locked `FOR UPDATE OF` the
  photo row alone, so two requests at once end each row once: the
  second waits, finds it `FAILED` and leaves it.

The Property is checked by an anti-join (`NOT EXISTS` a deleted
Property of the row), where C-4 says "joins `properties`". Measured
once on a local PostgreSQL 16, one organization of 10,000 Properties
with 20 photos each (every hundredth Property deleted, two rows stale
`SCANNING`) among twenty organizations of 1,000 Properties: with the
inner join, the statement prepared by `psql` moved to PostgreSQL's
generic plan after its fifth run and probed every Property, 126 ms a
run; with the anti-join it kept the custom plan, one index scan of
`media_assets_organizationId_propertyId_status_idx` over the
organization's range with the states in its condition, 4 to 6 ms.
Through Prisma, twelve runs on one connection took 53 ms (the first,
connecting) then 5 to 8 ms. Forced onto a generic plan
(`plan_cache_mode = force_generic_plan`), the anti-join also took
about 88 ms a run, against 141 to 225 ms for the inner join: the gain
relies on PostgreSQL keeping the custom plan. The tests assert
results, never a plan.

## Decision 5 — The end state (C-5)

`FAILED`, its original kept: it holds no place and counts nothing,
and is never deleted, quarantined or rejected. Complete scans its
kept bytes again and Retry gives a new link (ADR-0165), through the
API or the upload panel's Retry in the same browser session; after a
reload the page offers Delete, as for any `FAILED` photo. Delete works
as for any photo. A `PENDING_UPLOAD` photo whose file never came reads
"Upload did not finish"; one whose file came but was never completed
completes from its kept file.

## Decision 6 — The setting (C-6)

`UPLOAD_ABANDONED_AFTER_SECONDS`, plain digits, default 900 (Q1), so a
production process always has it. Refused below 600 s, the upload link's
life (C-6, as `PENDING_UPLOAD` is covered; above the 300 s request
limit, V1), and above 999,999 s, copied from `isRateLimitValue` as a
typo guard (S8). The floor keeps a link from being ended while it is
still valid, up to two small gaps: the row's stamp is taken by the web
host's clock a moment before the link is signed, and the age is measured
by the database's clock, which may run ahead of the web host's. At
exactly 600 those can end a link in its last moments; the photo is
`FAILED` and Retry gives a new link. The default leaves 300 s. The floor
no longer guards a live request; ADR-0231 does. Read in
`apps/web/src/lib/property.ts`; the service ends nothing where none is
passed, as in the tests that do not exercise it.

## Decision 7 — Left open (C-7)

A page view does not end a stuck photo; the Units figure and the video
start's storage refusal count it until the next upload request; a throw
in processing leaves a row `PROCESSING`; an abandoned or deleted
`PROCESSING` photo's processed copies stay in storage. These are
PT-12a3's `TODO` items. Were `PROCESSING` ever covered, a late write
of an old request could also overwrite a retried photo's processed
copies, as they live under fixed keys.

## Consequences

- A member whose own upload is still running at the age gets one
  error, "This asset changed or deletion was requested while the
  operation was in progress", at its next write (ADR-0231); the photo
  is `FAILED` with its file, and Retry works. The age alone cannot
  make this safe, as no deadline bounds a running request.
- Each upload request runs one more statement and, when it ends
  nothing, writes nothing.
- The new text is stored on the row, as the other reasons are, and
  shown where a photo's reason is shown today.

## Tests

`packages/domain/src/property/property.test.ts`, on the in-memory
twin, which mirrors the statement against its own clock: the three
states end past the age with their texts, original kept, one entry
and one line each; nothing ends at the age itself, twice, or without
the setting; a photo asked to be deleted, a deleted Property's photo
and another organization's photo are left; Complete and Retry run it
before their read; a list writes nothing; an entry that cannot be
written ends nothing and fails the request; a photo marked for
deletion while still `SCANNING` is left; nothing ended reaches the
three responses; neither a member refused the permission (a `VIEWER`)
nor a non-member ends anything, in any of the three.
`tests/e2e/support/environment.test.ts` holds that the browser test
refuses the setting from the shell. `packages/shared/src/env.test.ts`
holds the setting's default and bounds. The database tests are
PT-12a3's.
