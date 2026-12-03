# API Changes — PT-10b5

The engine's checks P17.4 to P17.6 for alert policies, exercised on
fixture policies alone (ADR-0223, "Built in PT-10b5"). Production
readiness, part 2. **No API change**: no route, request, response,
stored value, audit entry, application permission, migration or app
code changes. No alert policy is declared and nothing is applied
before G1. The repository keeps no OpenAPI file; this summary is the
change record.

- `infra/policy/check-plan.ts`: P17.4 to P17.6 (`policies()`);
  `RULES.P17` names the policies; `Lists` gains `policies`, which
  `LISTS` reads from `monitoring.json`.
- `infra/policy/monitoring.json`: `policies`, empty until PT-10b7.
- `tests/infra/negative/log-match.tf.fragment` (new), refused by P17.
- `tests/infra/policy.test.ts`: "the alert policies (PT-10b5)", with
  two fixture policies built in the test; two earlier cases now also
  expect P17's refusal of an unlisted policy; the fragment list.
- ADR-0223's appended section, "Built in PT-10b5"; `TODO.md`'s "Open
  in PT-10b5" and three amendments; one note each in
  `infra/README.md`, `tests/README.md`, the Roadmap, the part 2 gap
  analysis and `docs/migration-notes.md`.

No `CHANGELOG.md` entry, as for the other PT milestones. Still 12
checks.
