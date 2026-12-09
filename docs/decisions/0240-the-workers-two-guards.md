# ADR-0240 — The worker's two guards

Status: Accepted (PT-14a3b, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, call C-8 and findings F12 and S10. A milestone
of production readiness, part 2, approved by the product owner on
2026-11-26. No migration; CI still runs 13 checks. Tests only: no
production code changes.

Builds on: ADR-0106 (Decision 2: the development pipeline's assembly
is refused in production), ADR-0237 (the worker's start check) and
ADR-0239 (Decision 1: the production assembly runs no step; Decision
4: these two guards are PT-14a3b's).

## Context

Two things were held by no test. Reconciliation maintenance and the
two services it sweeps through had no dormancy guard, so the TODO
entry "Nothing schedules `runOnce`" rested on nothing (F12). And
nothing stopped another file importing the production folder, which
builds the production runners (S10). C-8 asks for a reconciliation
guard, and for the folder to be listed exactly and imported only by
`main.ts`. ADR-0239 Decision 4 records the CTO's split of both into
this PR.

## Decision 1 — Who builds reconciliation maintenance (F12, C-8)

`packages/domain/src/reconciliation/dormancy.test.ts` reads every
TypeScript and JavaScript file under `apps` and `packages`, outside
test files, `testing` folders, `node_modules`, `.next` and `dist`,
with comments stripped. The rule: `createReconciliationMaintenance`,
`createReconciliationService` and `createSubmissionOutcomeService` are
named, at all, only by the three files that define them and the two
assemblies, the development pipeline's and the production worker's.
Each assembly calls all three, and neither names `runOnce`. Matching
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

An import, for the third rule, is a module path written as a literal in single,
double or backtick quotes after `from`, `import`, `import(` or `require(` that
resolves into the folder, or that names `@app/worker/…production…` or, once
normalized, `worker/src/production`, which also catches a path through the web
app's `@/` alias. A path starting with `.` resolves from the importing file's
folder and any other from the repository's root, where the root `tsconfig`'s
`baseUrl` points. A `typeof import(…)` right after a `<`, as a type argument is
written, `<typeof import(…)>`, is not counted, even where the `<` is a
comparison; anywhere else it is. The scan reads every TypeScript and JavaScript
file of the repository's root and of `apps`, `packages`, `tests`, `infra`,
`prisma` and `.github`, skipping `node_modules`, `.next` and `dist`.
`main.test.ts` mocks the start check through `vi.doMock` and a `typeof import()`
type argument, and the scan counts neither as an import: the mock's path follows
none of those words, and the type argument is skipped.

## Considered and not done

- **The reconciliation guard matching calls alone** (`name(`), as its
  first draft did. It would miss a builder imported under another
  name.
- **Counting what a file loads at run time without an import.**
  `main.test.ts` loads the start check through `main.ts` and through
  Vitest's `importOriginal`; the rule is about the imports a file
  writes itself.

## Consequences

- A third builder of reconciliation maintenance in `apps` or
  `packages`, or a second importer of the production folder in the
  folders the scan reads, fails `pnpm run test` and needs its own
  admission, by name, and the review that goes with it.
- PT-15a's planned `pass.ts` is a new file in the folder, so PT-15a
  lists it in the folder guard. It is to take maintenance from the
  assembly and name no builder, so the reconciliation guard would need
  no admission for it.
- Both scans read text, not a parsed program: comments are stripped and quoted
  text kept by pattern. A module path that is not a literal, or a name built at
  run time, is not seen, and code the patterns misread, such as a quote inside a
  regular expression, may not be; the review reads both.

## Tests

The two guards, run in `verify`: two tests in the reconciliation
guard and three in the folder guard. Each was checked by mutation; the
changes and what failed are in `docs/migration-notes.md`, section
PT-14a3b.
