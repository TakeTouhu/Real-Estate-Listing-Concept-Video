# ADR-0214 — Infrastructure plans pass a policy engine with rule ids

Status: Accepted (PT-10a2, 2026-12-02). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (row
PT-10, gap G-3 of the PT-10 plan). It writes no owner value: every
value it reads is a fake of CI's fixture or a list of the code as it
stands. No migration, no application code. ADR-0212 is not edited.
PT-10a3 builds under this ADR too and appends its own section.

## Context

PT-10a1 (ADR-0212) gave CI an offline plan of `infra/tofu/` but nothing
that reads it. The PT-10 plan's rules P1 to P14 (its section 10) are
to refuse, on that plan, what ADR-0054 and the owner's answers forbid.
The CTO split them across the PT-10 milestones: this one builds the
engine, its rule ids, P1, P12 and P13, the negative fragments and the
CI step that runs them (the CTO's calls C-3, C-5 and C-19, and S11).

## Decision 1 — One engine file, run offline

`infra/policy/check-plan.ts` reads the JSON of `tofu show -json` and
returns every refusal, each with its rule id, an address and the
problem. It prints no input's value: a planned API's name only when it
has a Google API's form, and an address as the plan writes it, so only
an instance key the code took from an input would show one. It
imports only `node:` built-ins and
its own JSON lists, with `with { type: "json" }` (C-5), so the pinned
Node.js image runs it by type stripping with no network, as it runs
the preflight. Run as `node infra/policy/check-plan.ts <plan.json>`, it
prints `Refused: <id> <address>: <problem>` for each and exits 1, exits
0 with none, and exits 2 with no file named. A file it cannot read as
JSON is refused with the fixed line `Refused: not a plan's JSON` and
exit 1, never a piece of the file. Vitest imports the same
rules. A file that is no plan is refused by all three rules, since
each finds what it needs missing.

## Decision 2 — Rule ids

Each rule keeps the PT-10 plan's id, P1 to P14; `RULES` holds those
built so far, with what each holds: P1, P12 and P13. Each later
milestone adds the rule for what it builds, with its negative tests,
as the CTO's split names it.

## Decision 3 — P1: no scheduler, trigger or other code

Refused on every declared resource and every planned instance: a type
not on `infra/policy/resource-types.json`'s exact allowlist, named as
"a scheduler, trigger or event type" when it starts with one of that
file's prefixes (Cloud Scheduler, Eventarc, Cloud Tasks, Workflows,
Pub/Sub, Cloud Functions, Cloud Build triggers, bucket notifications,
Composer, BigQuery transfers and the Cloud Run worker pool, each name
read in the pinned provider's schema); a data source, keyed
`data.<type>`, on the same list; a provider other than the one
pinned; a module; a provisioner; and a written or planned
`start_execution_token`, `run_execution_token`, `rotation` or
`topics`. The APIs the plan enables must be exactly
`infra/policy/apis.json`, the list G1 compares the project with
(ADR-0212 Decision 6), so an API not listed, one listed but not
enabled, and one not known when planned are each refused.

The prefixes only name the refusal; the allowlist is the guard, so
a type matching none, such as a transfer job with a schedule, is
still refused, and adding a type to `allowed` is the reviewed act.

**The allowlist holds only the types the code plans today**,
`google_project_service`. Each later milestone adds its own types, so
each is reviewed where it is written. The counts of C-17, one service
and two jobs with `workloads` on and none with it off, come with that
input and those resources (PT-10a10, PT-10a12).

## Decision 4 — P12: the inputs and the fixture

`infra/policy/inputs.json` holds each input's name and the fixture's
fake value. The declared inputs must be exactly its names (C-6: no new
input can feed a value), each `required`, with no `default`, and the
plan's value of each must equal the fake one. A value is compared,
never printed. Each name is read as the plan's own key, so an input
named `__proto__` or `constructor` is an input not listed. P12 is a
check of CI's fixture plan; how a plan with G1's real inputs is
checked is not decided here.

## Decision 5 — P13: the region

Storage locations follow the one region (C-19, S8). In the plan: each
configuration of the provider, an alias included, and every `location`
or `region` written in a resource, at any depth, must reference
`var.region` and nothing else, so a name, a local or a computed value
with no reference is refused; every such field planned with a value
must equal the region's, compared without case, since the provider
upper-cases a bucket's location (F16); and a secret replicated
automatically is refused. The plan's JSON keeps an expression's
references, not its text, so a function of `var.region`, such as
`upper(var.region)` or a `lookup` keyed on CI's fake region, passes
there; the lookup would plan outside the region at G1. **The
preflight therefore reads each root file's text** and refuses a
`location` or `region` argument or object key written as anything but
`var.region` alone. A location planned null, left
unwritten for Google's default, is not refused by P13: the milestone
adding a type with an optional location writes it (TODO). A resource
with no such field, such as a global one, is not P13's to see; where
the entrance and logs sit is the owner's Q5, answered, and its
milestones' (PT-10a7, PT-10a11).

## Decision 6 — The negative fragments

A negative case that must fail through a real plan is a
`tests/infra/negative/<name>.tf.fragment` file, never a root (S11):
OpenTofu reads no `.fragment` file and the preflight takes none for
OpenTofu code. Its first line is `# Refused by <id>.`, and a test
holds that line, the name and an id `RULES` holds. The first is
`trigger.tf.fragment`: a paused Cloud Scheduler job with no timing
whose target is the reserved `example.invalid`, in the region, so P1
alone refuses it (measured below).

## Decision 7 — The CI step

The `infrastructure` job's offline step, the one step given the dummy
token, now also copies each fragment alone into the root's copy as
`negative.tf`, plans it on the fixture and writes its JSON, then
removes it. A new step, **Check the policies**, runs the engine in the
pinned Node.js image with no network, read-only mounts and the
runner's user: the plan must pass, and each fragment's plan must exit
1 with refusals of exactly the rule its first line names. Its limit,
3 minutes, is the CTO's value inside the owner's 20-minute job limit
(PT-10 Q1). `tests/container-images.test.ts` holds both steps word for
word. Still 11 checks.

## Measured

On 2026-12-02, with OpenTofu 1.13.11 (its zip's SHA-256 checked again)
and the provider's `linux_amd64` zip read from its release, whose
SHA-256 is the lock file's `zh:3d9eee56…7eb5c`, in an empty network
namespace with an empty `HOME`: the root's plan passes; the trigger
fragment plans offline and is refused by P1 alone; and the two steps,
run from `ci.yml`'s own text with OpenTofu and Node.js in place of the
container, fail when a fragment names another rule, when its plan
passes, and when it names no rule. `plan-good.json` is that root's
plan, cut to what the rules read.

In review, the same offline plan of a root adding a bucket at
`lookup({ "zz-offline1" = "zz-offline1" }, var.region, "US")`, an
aliased provider in `us-central1` and an input named `__proto__`
passed P12 and P13. Now the engine refuses the alias and the input,
and the preflight refuses both written regions.

## Not decided here

- P2 to P11 and P14: the milestones that build what they guard.
- How G1's plan, with real inputs, is checked.

## Consequences

- A pull request whose plan adds an unlisted type, provider, module,
  provisioner, trigger field, API or input, or a location written or
  planned outside the region, fails the `infrastructure` check.
- A new resource type, API or input is a change to the engine's JSON
  lists, reviewed with the code that needs it.

## Risks

- **The engine reads OpenTofu's plan format.** A tool upgrade that
  moved a key would leave a list empty; P1's API check and P12 then
  fail closed, and the upgrade is a reviewed PR whose CI plan proves
  it.
- **A fragment is not preflighted.** It is planned in a copy with the
  provider already fetched and no network, so it can fetch nothing.
- **The preflight reads text line by line.** It fails closed, so a
  heredoc line holding `region = x` is refused too; a
  location written across lines is refused, never read as one.
- **A computed object key is not read as a location.** The preflight
  reads a literal `location` or `region` key, bare, quoted or
  templated; a key computed from an expression, such as
  `(local.k)`, is not. No type the code plans today takes an object
  with such a field, so this is revisited when a milestone allowlists
  one.
