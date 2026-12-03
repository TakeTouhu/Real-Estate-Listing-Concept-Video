# API Changes — PT-10b2

The three monitoring types allowed and fully classified; the
Monitoring API enabled; uptime checks refused as triggers. Production
readiness, part 2. **No API change**: no route, request, response,
stored value, audit entry, application permission, migration or app
code changes, and no monitoring resource is declared. The repository
keeps no OpenAPI file; this summary is the change record.

## The infrastructure code

- `infra/tofu/apis.tf` and `infra/policy/apis.json`:
  `monitoring.googleapis.com`, the eleventh API, with
  `disable_on_destroy = false` (ADR-0223 Decision 3).

## The policy engine

- `infra/policy/resource-types.json`: `google_monitoring_alert_policy`,
  `google_logging_metric` and `google_monitoring_notification_channel`
  allowed; `google_monitoring_uptime_check_config` and
  `google_monitoring_snooze` in `triggers`.
- `infra/policy/schema-fields.json`: regenerated from the pinned
  provider 8.12.0 with the three types.
- `infra/policy/time-fields.json` and `not-time.json`: every
  time-like field of the three types classified; `severity` and
  `alert_strategy.auto_close` the owner's by hand (ADR-0223
  Decision 6).
- `infra/policy/check-plan.ts`: `sensitive_labels` in P2's
  `SECRET_FIELDS`; `RULES.P7` adds "every alert threshold and
  severity"; `RULES.P13` names the three types global. No new rule:
  P17 is PT-10b3 to PT-10b5's.

## The tests

- `tests/infra/policy.test.ts`: "the monitoring types (PT-10b2)", and
  the fragment list holds `uptime-check.tf.fragment`.
- `tests/infra/negative/uptime-check.tf.fragment` (new): refused by
  P1 alone through CI's existing loop, with no workflow edit.
- `tests/infra/fixtures/plan-good.json` and `schema-good.json`: the
  eleventh API's instance and the three types' schema, cut from the
  offline plan and schema.

## The documents

- `docs/decisions/0223-monitoring-as-code-three-types-and-the-engines-p17.md`
  (new).
- `docs/decisions/TODO.md`: a new section, "Open in PT-10b2".
- `infra/README.md`, `tests/README.md`, `docs/architecture.md`, the
  Roadmap, the part 2 gap analysis and `docs/migration-notes.md`: one
  note each.

Still 12 checks.
