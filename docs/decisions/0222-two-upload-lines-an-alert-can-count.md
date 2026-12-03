# ADR-0222 — Two upload lines an alert can count

Status: Accepted (PT-10b1, 2026-12-03). The CTO's decisions for
PT-10b of 2026-12-03, row PT-10b1. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. It
writes no owner value and needs none of the owner's PT-10b questions
Q1 to Q4. No migration, no route, no stored value, no OpenTofu code,
no CI workflow change; the production-mode job's log report accepts
the one quarantine line its browser test causes (Decision 6); still
12 checks. ADR-0164, ADR-0182, ADR-0196 and
ADR-0211 are not edited.

Builds on: ADR-0164 (the scan-failure warning, written so that its
failure changes no verdict), ADR-0182 (a log message is a constant),
ADR-0196 and ADR-0201 (the upload's lines by a constant code and the
asset's id), ADR-0211 (a photo whose image could not be processed).

## Context

PT-10b is to alert on Cloud Logging lines through log-based metrics.
Two upload events wrote no line (the plan's gap G-4):

- **Malware found.** `AssetService.completeUpload` quarantines the
  photo when the scan answers `INFECTED` and writes the audit entry
  `asset.quarantined`, in PostgreSQL only.
- **An image that could not be processed.** The image library's error
  is caught and dropped; the photo is `FAILED` with its original
  deleted (ADR-0211), audited as `asset.failed`, in PostgreSQL only.

A log-based metric counts log entries, not database rows (inferred).
The planned counters M3 and M4, and the alerts AL3 and AL4, have no
source without a line. `AssetServiceLog` had `error` alone.

## Decision 1 — Two `WARNING` lines of the component `assets`

`AssetServiceLog` gains `warn`, with `error`'s field shape. The web
app's wiring is unchanged: `createLogger({ base: { component:
"assets" } })` (`apps/web/src/lib/property.ts`), whose `warn` writes
`severity` `WARNING` (ADR-0181).

| `code` | Message | Written |
|---|---|---|
| `MALWARE_FOUND` | `The malware scan found an upload infected` | the scan answered `INFECTED` |
| `IMAGE_NOT_PROCESSED` | `A photo could not be processed` | the image library threw |

Both are `WARNING`: the system did its job. How severe an alert on
them is, and whether to alert at all, is the owner's (PT-10b Q2), not
the line's.

## Decision 2 — `code` and `assetId`, nothing else

Each line holds the two fields alone. Never the signature's name (the
scanner's `detail`, never read past the verdict), a storage key, the
organization, the Property, the file name or the caught error's text,
the rule of ADR-0196's lines. The asset's id is what a later runbook
starts from; how an operator may read its row is PT-10b6's and the
owner's (break-glass, ADR-0054 Decision 6).

## Decision 3 — Where in the flow

Each line is written in the branch itself, before the status is
written: `MALWARE_FOUND` before the quarantine, `IMAGE_NOT_PROCESSED`
in the catch before `FAILED`. A later failure of that completion (its
status write lost to a deletion, the original's delete, the audit
entry) cannot lose the line. One completion writes at most one of
them; a photo whose image fails, sent again and failing again, writes
another `IMAGE_NOT_PROCESSED`. A quarantined photo cannot be sent
again.

So a quarantine whose status write loses to a member's deletion
still writes `MALWARE_FOUND`: the scan did find malware, which is
what the line's message says, not that the photo was quarantined. No other
completion path writes either line: `READY`, `REJECTED`, and
`FAILED` by the scanner (ADR-0164's line covers that one) write none.

## Decision 4 — A logger that throws changes nothing

Each write is wrapped, as ADR-0164's scan-failure line is: a logger
that throws is ignored, and the answer, the row's status and reason,
the original's deletion and the audit entries are what they would
have been. A test proves it for both lines. The `error` lines of
ADR-0196 and ADR-0201 are not changed here (`TODO.md`, "Open in
PT-10b1").

## Decision 5 — Constant messages; the test log

Both messages are string literals, so the constant-message guard
(`tests/observability/constant-log-messages.test.ts`) passes with no
new listed entry. `noLeftoverOriginal`, the log of tests whose
storage never fails a delete, drops a warning and still fails on an
error line.

## Decision 6 — The production-mode job's log report

`production-mode`'s browser test quarantines exactly one file (a JPEG
with the EICAR file behind it) through the web container, so its log
now holds one `MALWARE_FOUND` line. `tests/production/log-report.mjs`,
which fails on any `WARNING` it does not list (ADR-0178), requires
exactly that one line, `component` `assets`, as it counts the outage's
line, and still refuses any other warning, `IMAGE_NOT_PROCESSED`
among them: the test uploads no photo the image library fails on. The
workflow's step is unchanged.

## Measured

- `packages/domain/src/property/property.test.ts`, "the two upload
  lines an alert counts (ADR-0222)": each line written once with
  `code` and `assetId` alone, holding no signature name, key,
  organization, Property, file name or error text; the outcome equal
  with a logger that throws; no line for `READY`, `REJECTED` or a
  scanner's `FAILED`. Removing the wrap fails both "throws" cases.
- `tests/integration/failed-photo-original.db.test.ts`: against
  PostgreSQL, a photo whose image fails writes the one line; a
  scanner outage writes none.
- `tests/production/log-report.test.ts`: the quarantine line counted
  by its seven fields, without its asset; none, two, an
  `IMAGE_NOT_PROCESSED` line or the code from another component fail
  the report.

## Not decided here

- The counters M3 and M4 (PT-10b4), the alerts AL3 and AL4
  (PT-10b8), their severities and thresholds (the owner's Q2 and
  Q3) and their runbooks (PT-10b6).
- Whether a customer is told about a quarantine: the owner's, left to
  PT-10b6's runbooks (CTO call C-13).
- A line for a photo left `SCANNING`, which needs a rule on when a
  scan is abandoned, and an asset or route on the scan-failure line,
  whose adapter sees no asset (`TODO.md`, "Open in PT-10b1").

## Consequences

- An operator can find each event in Cloud Logging by
  `jsonPayload.component="assets"` and its `jsonPayload.code`
  (inferred: Cloud Run reads a JSON line as `jsonPayload`; no
  deployment exists to run it).
- PT-10b4's metrics have a source; nothing counts the lines yet.

## Risks

- **A customer can cause both lines**, with a test virus file or with
  broken photos; how many lines raise an alert is the owner's (Q2,
  Q3). Each line needs an upload, bounded by the upload rate limit.
- **The line may not reach the counter.** That Cloud Run's entry holds
  the fields as `jsonPayload` is unmeasured; G1 proves it.
