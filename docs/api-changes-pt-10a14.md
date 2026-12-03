# API Changes — PT-10a14

The engine's real-plan mode: a plan of real inputs can pass, a fixture
value cannot. Production readiness, part 2. **No API change**: no
route, request, response, stored value, application permission,
migration or OpenTofu code changes. The policy engine gains one
command-line argument; CI's call is unchanged and CI runs no real
plan. Nothing is applied, deployed, run or pushed. The repository
keeps no OpenAPI file; this summary is the change record.

## The engine

- `infra/policy/check-plan.ts`: `node infra/policy/check-plan.ts
  <plan.json> <schema.json>` is CI's mode, unchanged; a third
  argument `--real` asks for real-plan mode (ADR-0221). Exit 0 passes,
  1 is a refusal or a file that is not JSON, 2 is the usage line for
  any other argument. In real-plan mode P12 keeps the exact input set
  with no default, and refuses a value of another kind than the
  fixture's, a map with other keys, and any fake value or shape of
  CI's fixture, which it no longer requires. No other rule changes.
- `tests/infra/policy.test.ts`: the real-plan cases and the exit
  codes.

## The documents

- `docs/decisions/0221-the-engines-real-plan-mode.md` (new).
- `docs/release-procedure.md`: the engine step and the bootstrap's
  first file, amended; `docs/g1-check-list.md`: G1-09, amended.
- `docs/decisions/TODO.md`: "How G1's plan, with real inputs, is
  checked" closed, and a new section, "Open in PT-10a14".
- `infra/README.md`, `tests/README.md`, `docs/Roadmap.md`, the part 2
  gap analysis and `docs/migration-notes.md`: one note each.

Still 12 checks.
