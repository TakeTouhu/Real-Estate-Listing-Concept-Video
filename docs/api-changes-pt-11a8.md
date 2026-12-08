# API Changes — PT-11a8

The check job's engine rules. Production readiness, part 2. **No HTTP
API change**: no route, request, response, stored value, audit entry,
application permission or migration changes, and no application or
OpenTofu code changes. The policy engine and its suite change; nothing
is applied. No new ADR: ADR-0230 is merged and its "Not here" names
these three rules as this milestone's; this file, the migration notes
and `TODO.md`, "Open in PT-11a8", are the record.

## The engine

- **P1** (rule text extended): `vpc_access` on the check job is
  refused, written in the configuration or planned, so the job has no
  path to the database's network (C-8, S2). Any planned block counts,
  an egress setting alone included; the migrate and ops jobs keep
  theirs.
- **P12 under `--real`** (rule text extended):
  - `first_deployment_checks` planned `true` is refused unless
    `environment` is planned exactly `staging`, with `workloads` on or
    off, as the input's own validation refuses it (ADR-0230 Decision
    2, S9). A value that is not a bool is refused by P1 and by P12's
    kind, as before. CI's mode is unchanged: the fixture's equality
    holds `staging` and the input on.
  - `checks_image`'s digest of one digit repeated, such as the
    fixture's zeros, is admitted while the check job is not planned:
    `workloads` or `first_deployment_checks` planned `false`. With
    both on, or the input not planned as a bool, it is refused as
    before. Every other image input keeps ADR-0221 Decision 4's rule,
    zeros admitted with `workloads` off alone, and every other fake
    value or shape of the fixture stays refused in `checks_image` too.
    The plan places these zeros under P11; the refusal is P12's, where
    ADR-0221's fake-digest rule is. ADR-0221 is not edited.
- The removal of PT-11a7 (`removesChecks`) is unchanged: step 8b's
  plan, the job's delete alone with the input off, passes, its input
  file holding G1's digest or zeros (the CTO's call: zeros; PT-11a9
  writes it).

## Tests

`tests/infra/policy.test.ts` gains a block, "the check job's engine
rules (PT-11a8)": P1's and P12's texts; `vpc_access` on the check job
written and planned, written alone, planned alone, and as an egress
setting alone, each refused in both modes, and the other jobs' passed;
under `--real`, the input on in staging passed, in production refused
with the job planned and with `workloads` off, off in production
passed, a string refused by P1 and by P12's kind, not by the staging
rule, `Staging` and no environment refused; CI's mode left to the
fixture's equality; the check image's zeros passed with the input
off (no job, or the job removed), with `workloads` off and in
production with the input off, and refused with the job planned or
the input a string or not planned; another image's zeros, the other
images' zeros and the fixture's own `checks_image` still refused with
the input off.

## CI

No workflow change and no new fragment. A fragment is a new file in a
copy of the root, so it can only declare a new resource: a second job
with `vpc_access` is refused by P1, P6, P7 and P11 together, not by one
named rule, and the check job itself cannot be changed. Production
with the input on cannot be a fragment either: CI plans the fixture's
inputs in CI's mode, and OpenTofu's validation refuses that plan. The
cases are the policy suite's, as PT-10a12's, PT-11b5's, PT-11b6's and
PT-11a7's were. Still 13 checks. No `CHANGELOG.md` entry, as for the
other PT milestones.

Not here: PT-11a9's G1 items and release steps, which name the input
files.
