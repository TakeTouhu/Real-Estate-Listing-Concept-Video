# API Changes — PT-15a

The worker's one-pass command (ADR-0245). Production readiness, part
2. No migration, dependency, setting, number or customer-visible text.
No route changes.

## HTTP

No route or answer changes.

## Database

No schema change. Once a production start is accepted, which none is
until a route exists, one pass reads and writes what the eight steps
always have, and inserts into `work_defects` through its repository
(ADR-0244).

## Internal API

- `apps/worker/src/production/pass.ts` (new):
  - `runWorkerPass(steps, items, nextId)`: each of the eight steps'
    `runOnce` once, in the order of `WORKER_STEPS`, with `items`;
    returns `FINISHED` with each step's counts, or `STOPPED` with the
    step that threw, an `AppError`'s code or `null`, and the counts so
    far.
  - `runProductionPass(accepted, logger)`: builds the database client,
    one process runner wrapped by `twoProgramRunner`, the defect
    repository and the production assembly on the accepted start's
    values; runs one pass; writes one line; closes the client; returns
    exit code 0 or 3.
  - `twoProgramRunner(runner)`: answers any program but
    `/usr/bin/ffmpeg` and `/usr/bin/ffprobe` `LAUNCH_FAILED`, never
    launching it.
- `apps/worker/src/tally.ts` (new): `PassCount`, the count tables and
  `tally`, moved unchanged from the development pipeline command,
  which imports them and still exports `PassCount`.
- `apps/worker/src/main.ts`: on a start the check accepts, loads
  `./production/pass` with `import()` and sets the pass's exit code.

## Logs and exit codes

| Line | Level | Fields | Exit code |
|---|---|---|---|
| `worker pass finished` | `INFO` | `counts` | 0 |
| `worker pass stopped` | `ERROR` | `step`, `code`, `counts` | 3 |

`counts` maps each step that ran to `changed` and `failed`; `step` is
`null` and `counts` empty when the pass threw while it was built.
`code` is an `AppError`'s code or `null`; no message, stack or value
is written. The refusals (`worker arguments refused`, exit 2;
`worker start refused`, exit 4) are unchanged; a pass that cannot be
loaded, or a throw that escapes it, is refused as a start, exit 4.

## Tests and CI

`pass.test.ts`, `main.test.ts`, the production folder's guard and
five dormancy guards and the repository's static test (ADR-0245,
"Tests"). No new CI check.

Not applicable: OpenAPI (no route changes), the ER diagram (no schema
change), `CHANGELOG.md` (no entry for this plan's PRs). The sequence
diagram is in ADR-0245; the architecture diagram's worker node and the
worker row of `docs/architecture.md` are amended.
