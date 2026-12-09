# API Changes — PT-14a2

The worker starts on its start check. Production readiness, part 2;
no ADR (the CTO's decisions of 2026-12-09, C-5, C-6 and C-8, findings
F1 and S10). **No migration, no dependency, no setting and no
customer-visible text.** The worker's image is unchanged and still
refuses every start by default (ADR-0151 Decision 4).

## HTTP

No route or answer changes.

## The worker's start file

`apps/worker/src/main.ts` takes one word, `pass`:

| Run | Line | Exit code |
| --- | --- | --- |
| no word, any other word, or `pass` with anything after it | `worker arguments refused` | 2 |
| `pass` | `worker start refused`, with `problems` and `variables` (ADR-0237 Decision 5) | 4 |
| `pass`, the check itself throwing | `worker start refused`, with nothing else | 4 |

Each line goes through the logger at error level, with a constant
message and nothing of the words given, of a value, of an error's text
or of a stack. The exit code is set, never forced. Until a production
route exists, `pass` is always refused (ADR-0237 Decision 3); an
accepted start would end there, with nothing run, until PT-15a adds
the pass.

`main.ts` imports only the start check, its loader
(`loadWorkerEnv`) and the logger. Of C-8, this PR holds only that:
the guards that list the production folder and refuse imports into it
from anywhere but `main.ts`, and the reconciliation guard, are
PT-14a3's.

## Removed

| What | Where |
| --- | --- |
| `bootstrapWorker`, `WorkerBootstrapResult`, `WorkerBootstrapDeps`: the Phase 0 bootstrap and its offline provider self-check | `apps/worker/src/bootstrap.ts` and its test |
| The package's export of the bootstrap | `apps/worker/src/index.ts` |
| The `main` field, and the `dev` (`tsx watch`) and `start` scripts | `apps/worker/package.json` |

No file imported `@app/worker`; the development pipeline,
`pnpm --filter @app/worker pipeline`, is unchanged and is how
developers move work locally (`docs/local-setup.md` section 4a).
`createVideoProvider` keeps its own tests.

## Docs

`docs/local-setup.md` section 4, `README.md`'s layout line and the
worker's node in `docs/architecture.md` no longer describe the
bootstrap. The worker's node and row are otherwise PT-14a3's and
PT-15a's.

## Tests and CI

`apps/worker/src/main.test.ts`, run in `verify`: a bare run and unknown
words refused with exit 2 and no word echoed; `pass` refused with exit
4 and no value in its line; a throwing check reported as a constant
line with exit 4; the file's imports, and no `process.exit`, `console`
or `process.env` in it. The outbox test's scan is anchored on
`apps/worker/src/main.ts`. No new CI check; CI still runs 13.

Migration: none.

Not applicable: an ADR (the CTO's split gives none),
`docs/er-diagram.md` and `docs/DataModel.md` (no migration), a
sequence diagram (the start is one check; the pass's sequence is
PT-15a's), OpenAPI (no route changes), `CHANGELOG.md` (no entry for
this plan's PRs).
