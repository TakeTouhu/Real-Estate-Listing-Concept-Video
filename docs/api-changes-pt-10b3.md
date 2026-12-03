# API Changes — PT-10b3

Alert recipients as an input and email notification channels, with
P17.1 and the items moved from PT-10b2 at its seam (ADR-0223, "Built
in PT-10b3"). Production readiness, part 2. **No API change**: no
route, request, response, stored value, audit entry, application
permission, migration or app code changes. Nothing is applied before
G1. The repository keeps no OpenAPI file; this summary is the change
record.

## The infrastructure code

- `infra/tofu/variables.tf`: the input `alert_recipients`, 1 to 16
  different `name@host` addresses, no default, not sensitive.
- `infra/tofu/ci-fixture.tfvars`: `alerts@example.com` and
  `alerts-2@example.com`, under RFC 2606's name.
- `infra/tofu/monitoring.tf` (new): one email channel per recipient
  with `workloads` on, none off, counted from the input.

## The policy engine

- `infra/policy/check-plan.ts`: `RULES.P17` and P17.1, the channels;
  `sensitive_labels` in P2's `SECRET_FIELDS`; `RULES.P13` names the
  three monitoring types global. P17 reads real-plan mode for the
  recipients' hosts; every other rule but P12 reads both modes alike.
- `infra/policy/monitoring.json` (new): the channel's address, kind,
  label and texts.
- `infra/policy/inputs.json`: `alert_recipients`, the two fixture
  addresses.
- `infra/policy/resource-types.json`: `google_monitoring_snooze` and
  `google_monitoring_uptime_check_config` in `triggers`.

## The tests

- `tests/infra/policy.test.ts`: "the alert channels (PT-10b3)"; the
  uptime check and the snooze refused as triggers; real-plan mode
  swaps the recipients to hosts under `vtv-stg.notlocalhost`.
- `tests/infra/negative/channel-literal.tf.fragment` (P17) and
  `uptime-check.tf.fragment` (P1), new; CI's loop runs them with no
  workflow edit.
- `tests/infra/fixtures/plan-good.json`: the input and the two
  channels, from the offline plan.

## The documents

- ADR-0223: an appended section, "Built in PT-10b3".
- `docs/release-procedure.md`: a new end section, personal data in
  plans (S6), and an amendment to step 4: P17 reads `--real` too.
  `tests/README.md`: a new end section, fake data in tests (S12), and
  one amendment.
- `docs/decisions/TODO.md`: a new section, "Open in PT-10b3", and
  amendments to three items of "Open in PT-10b2", one of them checked.
- `infra/README.md`, `docs/architecture.md`, the Roadmap, the part 2
  gap analysis and `docs/migration-notes.md`: one note each.

No `CHANGELOG.md` entry, as for the other PT milestones. Still 12
checks.
