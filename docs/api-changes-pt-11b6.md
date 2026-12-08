# API Changes — PT-11b6

The database server's CA mode is written as Google's shared CA, and P15
requires it. Production readiness, part 2. **No HTTP API change**: no
route, request, response, stored value, audit entry, application
permission or migration changes, and no application code changes.
The infrastructure code and its policy engine change; nothing is
applied. The repository keeps no OpenAPI file; this summary and
ADR-0229 are the change record.

## Infrastructure code

- `infra/tofu/database.tf`: the instance's `ip_configuration` writes
  `server_ca_mode = "GOOGLE_MANAGED_CAS_CA"`, Google's shared CA,
  whose server certificate names the instance's DNS name (inferred:
  Google's pages, read for the plan). Before, it was unwritten, so the
  API's default, the per-instance CA (inferred), would have applied.
  `server_ca_pool`, `custom_subject_alternative_names` and
  `server_certificate_rotation_mode` stay unwritten.

## The engine (`infra/policy/check-plan.ts`)

- **P15:** new refusals at the instance's address:
  `settings.ip_configuration.server_ca_mode, not GOOGLE_MANAGED_CAS_CA`
  (planned missing, unknown or another value);
  `settings.ip_configuration.server_ca_mode, not written as
  GOOGLE_MANAGED_CAS_CA` (not written exactly once as that constant
  alone); `settings.ip_configuration.server_ca_pool, written or
  planned`. The rule text names the mode. No other rule changes.

## Tests

- `tests/infra/fixtures/plan-good.json`: the mode written and planned
  on the instance, no longer unknown, by hand as `tofu show -json`
  writes the other values.
- `tests/infra/policy.test.ts`: a new block. P15 refuses the mode
  missing, `GOOGLE_MANAGED_INTERNAL_CA`, `CUSTOMER_MANAGED_CAS_CA`,
  lower case, written alone, planned alone, written from an input or
  as a choice holding it, a second written block, and a CA pool. It
  finds the mode and the pool in the pinned schema and holds the
  `ip_configuration` block of `database.tf` word for word.
- No negative fragment is added: see `TODO.md`, "Open in PT-11b6".

## CI

No workflow change. The `infrastructure` job plans the written mode
and runs `tofu fmt`, `validate` and the engine on it; CI's run is the
first offline plan of it. Still 13 checks.

No `CHANGELOG.md` entry, as for the other PT milestones. Not here: the
private DNS name (PT-11b6b) and the G1 documents, the CA's expiry
reading at each release included (PT-11b8).
