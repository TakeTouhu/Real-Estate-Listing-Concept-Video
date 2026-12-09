# ADR-0243 — The work-defects table

Status: Accepted (PT-16a, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-18 and C-19 and findings F2, F11, S11
and S12, and the CTO's amendment for PT-16a of the same day. A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26. Migration 39; CI still runs 13 checks. Nothing
records a defect yet (PT-16b) and nothing reads one (PT-16c).

Builds on: ADR-0050 (durable composition, whose runner isolates a
defect per candidate), ADR-0080 (the validation sweep does the same,
Decision 5), ADR-0082 (the settlement defect), ADR-0052 Decision 20
(terminal evidence is immutable; recovery is a new cycle), ADR-0191
and ADR-0193 (the upgrade seeds and the migration rules).

## Context

A composition defect is caught and counted, and the final validation
keeps its own or a settlement defect's code in one pass's report only.
Nothing durable names the row or the code, so an operator cannot tell
which deliverable is held, or why (TODO "Make a composition defect
findable before composition is activated"). PT-16a adds the place to
keep them; PT-16b has the composition plan (I), composition (J) and
the final validation (G) write to it, and PT-16c lets an operator list
it.

## Decision 1 — One table, closed values only (C-18, S11)

`work_defects` holds `id`, `organizationId`, `step`, `subjectId`,
`family`, `code` and `createdAt`, and nothing else: no message,
storage key, URL, payload, path or customer text can be kept. `step`
is an enum of the three steps that record, named as the worker names
them: `COMPOSITION_PLAN`, `COMPOSITION` and `DELIVERABLE_VALIDATION`.
`family` is an enum of the four defect classes:
`COMPOSITION_PLAN`, `COMPOSITION_EXECUTION`, `DELIVERABLE_VALIDATION`
and `DELIVERABLE_SETTLEMENT`. `subjectId` is the step's own row: the
job for the composition plan, the deliverable version for J and G.
`organizationId` is the scoped candidate's, with no foreign key, as
for `generation_transition_events`. The three step names are the
CTO's call, as the worker names its steps (TODO "Open in PT-16a").

`code` is text, held by one `CHECK`, `work_defects_code_check`, to the
closed codes of its own family: one `IN` list per family. The pair is
checked, not the code, since `CURRENT_DELIVERABLE_POINTER_MOVED`
belongs to two families. No length or pattern bound is added. A new
code takes a migration, which is where it is reviewed.

## Decision 2 — The lists are the domain's unions

`packages/domain/src/work-defect/` holds the port, its types and
`WORK_DEFECT_CODES`, each family's codes built from a record with one
key per member of its defect class's code union, so the compiler
refuses a missing or an extra code. A unit test holds each list equal
to its union by type, and member by member to the union as its file
writes it, and equal to the migration's `IN` list. `WorkDefectRecord`
pairs a family with its own codes only, and `assertWorkDefectRecord`
refuses anything else, or an empty organization or subject, with a
fixed message that names no value. The ids get no length or shape
bound: PT-16b's callers pass their own row's organization and id, the
CTO's call in TODO "Open in PT-16a".

## Decision 3 — Insert once, kept (C-19, S12)

`createWorkDefectRepository` (`@app/database`) has one method,
`record`, which checks the record and runs one
`INSERT … ON CONFLICT ("step", "subjectId", "family", "code") DO NOTHING`,
in its own statement, the values bound as parameters. The id is made
in code, `wdf_` and `randomId`, with no database default, as for
transition events. The raw statement and the id are the CTO's call
(TODO "Open in PT-16a"). A defect seen again every lease period keeps
its first row, and two writers racing neither fail nor write twice. A
record means a defect was seen once, at `createdAt`; whether its
subject is still held is read from the subject.

There is no update, delete, count or last-seen. Immutability is held
in code only, as for transition events: a role that may write the
table could change a row. A static test holds that the repository is
the one production file naming the table, that it inserts and does
nothing else, that no production file reaches the table through
Prisma's model (no production source names `workDefect`, so neither
member access, literal bracket access nor destructuring reaches it),
and that the model has the seven fields alone. The worker job's
database role, with no `UPDATE` or `DELETE` on it, is the
job-declaration row's (C-17).

## Decision 4 — A recovery cycle has a new subject (F11)

The key assumes that operator recovery works on a new subject id: a
new cycle, never a re-queue (ADR-0052 Decision 20). If PT-22b reuses a
subject's id, the same defect after recovery would write nothing, and
the evidence of its return would be lost; a TODO item asks PT-22b to
add a cycle to the key in that case.

The key also leaves out `organizationId` (C-19). It relies on subject
ids being unique across organizations, as job and version ids are: if
a second organization ever named the same subject, its record would
write nothing and the first organization's row would stand. A database
test holds that.

## Decision 5 — Nothing calls it, nothing reads it

The repository's name appears in its own file and the package index
alone, and nothing under `apps/web/` names the table, the model or
the repository; a static test holds both. No web route, page or
customer query reads it. The production assembly takes no recorder
yet (PT-16b).

## Considered and not done

- **Prisma's `createMany` with `skipDuplicates`.** Its
  `ON CONFLICT DO NOTHING` names no key, so a conflict on `id` would
  also pass in silence; the raw statement names the record's key.
- **A shape `CHECK` on `code`.** A bound such as 1 to 64 capital
  letters would be a new number and admit any word (S11).
- **A `CHECK` tying a family to its steps.** Which step records which
  family is C-20's rule, held in code by PT-16b's callers; the CTO's
  call adds no `CHECK` (TODO "Open in PT-16a").
- **Retention.** Any period is a new value and belongs to the data
  lifecycle; a TODO item records it, with organization deletion.

## Consequences

- An organization's records outlive its deletion until retention is
  decided.
- `@app/domain` exports `WORK_DEFECT_STEPS`, `WORK_DEFECT_FAMILIES`,
  `WORK_DEFECT_CODES`, `isWorkDefectRecord`, `assertWorkDefectRecord`
  and the types `WorkDefect`, `WorkDefectStep`, `WorkDefectFamily`,
  `WorkDefectRecord` and `WorkDefectRecorder`.
- The migration tripwires count 40 folders and name migration 39.

## Tests

`packages/domain/src/work-defect/work-defect.test.ts`: the lists
against the unions and the `CHECK`; every pair taken; a code under
another family, an unknown value and an empty scope refused, by type
and at run time. `packages/database/src/work-defect-repository.test.ts`:
the static rules of Decisions 3 and 5.
`tests/integration/work-defects.db.test.ts`: written once with its
values; a repeat, at once or later, writes nothing; one row per code
and per family of a shared code; every pair taken; a wrong pair
refused by the domain and by the `CHECK`, a lower-case or unknown code
by the `CHECK`; each row keeps its organization, and the first
organization's row stands for a subject a second one names.
`tests/migrations/seed/00000000000039.sql` and its `check.sql` line
carry seven rows through the upgrade rehearsal.
