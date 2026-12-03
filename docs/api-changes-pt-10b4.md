# API Changes — PT-10b4

Six project-scoped log-based counters, M1 to M6, with P17.2, P17.3 and
a test that their source lines exist (ADR-0223, "Built in PT-10b4").
Production readiness, part 2. **No API change**: no route, request,
response, stored value, audit entry, application permission,
migration or app code changes. Nothing is applied before G1. The
repository keeps no OpenAPI file; this summary is the change record.

- `infra/tofu/monitoring.tf`: six `google_logging_metric` counters
  with `workloads` on, none off.
- `infra/policy/check-plan.ts`: P17.2 and P17.3 (`counters()`);
  `RULES.P17` names the counters. `infra/policy/monitoring.json`:
  `metrics`, each counter's name, labels, filter, the line it counts
  and, for M1 and M6, each code as outage or content.
- `tests/infra/policy.test.ts`: "the counters (PT-10b4)";
  `tests/infra/monitoring-sources.test.ts` (new); the six counters in
  `tests/infra/fixtures/plan-good.json`, from the offline plan.
- ADR-0223's appended section, "Built in PT-10b4"; `TODO.md`'s "Open
  in PT-10b4" and two amendments; one note each in `infra/README.md`,
  `docs/architecture.md`, the Roadmap, the part 2 gap analysis and
  `docs/migration-notes.md`.

No `CHANGELOG.md` entry, as for the other PT milestones. Still 12
checks.
