# API Changes — PT-10a13

The release procedure, the bootstrap order and the G1 check list
(targets, not in force until G1). Production readiness, part 2.
**No API change**: no route, request, response, stored value,
application permission, migration, infrastructure code, policy rule
or test changes. Documentation only, and no ADR. Nothing is applied,
deployed, run or pushed. The repository keeps no OpenAPI file; this
summary is the change record.

## The documents

- `docs/release-procedure.md` (new): who may do what (deployers,
  within the limits the records set, and the runners); before every
  release, the roll-back floor (PT-2d's merge, `4c218694`) and the
  input file outside the repository; a release's steps, images by
  digest into `vtv-images`, the backend from outside the repository,
  plan, the engine, the migrate image applied and its job run (retries
  0, 1800 s, forward fix only) before the web revision; and the
  bootstrap order, the first apply with `workloads = false`, the hand
  steps, then `workloads = true` and DNS. Every step is a target.
- `docs/g1-check-list.md` (new): G1-01 to G1-36, each with what is
  checked, how, what passes, what happens on failure and its source.
- `docs/operator-procedures.md`: a section appended, "The ops job on
  Cloud Run": the job, who runs it, the command with only the
  arguments changed (Q11), the receipt through `vtv-ops` alone, the
  rotation of `database-url-ops` after a suspected override misuse
  (C-23) and the break-glass pointers.
- `docs/decisions/TODO.md`: amendments naming each item's G1 check,
  two items done, and a new section, "Open in PT-10a13".
- `infra/README.md`, `docs/Roadmap.md`, the part 2 gap analysis and
  `docs/migration-notes.md`: one note each.

Still 12 checks.
