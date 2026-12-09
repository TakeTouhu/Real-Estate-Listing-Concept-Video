# ADR-0240 — The worker's two guards

Status: Accepted (PT-14a3b, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, call C-8 and findings F12 and S10. A milestone
of production readiness, part 2, approved by the product owner on
2026-11-26. No migration; CI still runs 13 checks. Tests only: nothing
in `src` changes.

Builds on: ADR-0106 (Decision 2: the development pipeline's assembly
is refused in production), ADR-0237 (the worker's start file) and
ADR-0239 (Decision 1: the production assembly runs no step; Decision
4: these two guards are PT-14a3b's).

## Context

Two things were held by no test. Reconciliation maintenance and the
two services it sweeps through had no dormancy guard, so the TODO
entry "Nothing schedules `runOnce`" rested on nothing (F12). And
nothing stopped another file importing the production folder, which
builds the production runners (S10). C-8 asks for a reconciliation
guard, and for the folder to be listed exactly and imported only by
`main.ts`. ADR-0239 Decision 4 split both into this PR.

## Decision 1 — Who builds reconciliation maintenance (F12, C-8)

`packages/domain/src/reconciliation/dormancy.test.ts` reads every
TypeScript and JavaScript source of the web, worker and ops apps and
of every package, outside test files and `testing` folders, with
comments stripped. The rule: `createReconciliationMaintenance`,
`createReconciliationService` and `createSubmissionOutcomeService` are
named, at all, only by the three files that define them and the two
assemblies, the development pipeline's and the production worker's.
Each assembly calls all three, and neither calls `.runOnce(`. Matching
the name rather than its call catches an import under another name in
the file that imports it.

## Decision 2 — Who imports the production folder (S10, C-8)

`apps/worker/src/production/dormancy.test.ts` checks three rules:

- `apps/worker/src/production/` holds exactly the files the guard
  lists, so the PR that adds a file there adds it to the list.
- No file in the folder, the guard aside, loads `@app/video-providers`,
  the development pipeline, a `testing` module or `@app/worker`, or
  names the test provider's kit.
- The only file outside the folder that imports it is `main.ts`.

An import, for the third rule, is a module path written as a literal
in single, double or backtick quotes after `from`, after `import` or
`import(`, or after `require(`, that resolves into the folder or
names `@app/worker/…production…`. The scan reads every TypeScript and
JavaScript file of the repository's root and of `apps`, `packages`,
`tests`, `infra`, `prisma` and `.github`, skipping `node_modules`,
`.next` and `dist`. `main.test.ts` mocks the start check through
`vi.doMock` and a `typeof import()` type; neither is counted as an
import, since a mock names a path without loading it there and a type
loads nothing.

## Considered and not done

- **The reconciliation guard matching calls alone**, as F12 proposed.
  It would miss a builder imported under another name.
- **Counting what a file loads through another file.** `main.test.ts`
  loads the start check through `main.ts` and the mock's original;
  the rule is about what a file imports itself.

## Consequences

- A third builder of reconciliation maintenance, or a second importer
  of the production folder, fails `pnpm run test` and needs its own
  admission, by name, and the review that goes with it.
- PT-15a's planned `pass.ts` is a new file in the folder, so PT-15a
  lists it in the folder guard. It is to take maintenance from the
  assembly and name no builder, so the reconciliation guard would need
  no admission for it.
- A module path that is not a literal is not seen by either scan; the
  review reads it.

## Tests

The two guards, run in `verify`: two tests in the reconciliation
guard and three in the folder guard. Each was checked by mutation; the
changes and what failed are in `docs/migration-notes.md`, section
PT-14a3b.
