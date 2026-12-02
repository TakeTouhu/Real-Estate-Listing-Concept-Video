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

## Built in PT-10a3

*Appended in PT-10a3, 2026-12-02 (the PT-10 split's third PR; the
CTO's calls C-6 to C-8, findings F10, F11, S5 and S6). No new ADR: the
next free number stays 0215. The text above is not edited; where it
needs correcting, this section says so. It writes no owner value.*

**Decision 8 — P7 and the owner's list.** `infra/approved-values.json`
is the one place every time, retry, backup, retention and lifecycle
value is read (C-6). It is `[]`: the code plans no such value, so no
entry is due, and V12 and V13 enter with the ops job (PT-10a12). An
entry has exactly `id` (`V` and digits, then an optional letter),
`address` (a resource's or data source's in the root, no instance
key), `path` (a schema field, dots between blocks), `kind` and
`decision`, plus `value` for `value` and `fixed`, or `google` (the
behaviour the owner accepted) for `absent`. Each field is listed
once; one id may name several fields, as the plan's V3 names four
probe values, each its own entry. A `file:` or `env:`
address (clamd.conf, a container's environment) is refused until
PT-10a8 and PT-10a10 build their comparison.

**Decision 9 — The citation (C-8, S6).** `decision` must cite
`docs/decisions/<record>.md:<line>` or `:<first>-<last>`, at most 10
lines (the CTO's value), in an ADR: `TODO.md` is not one, since the
owner's answer is recorded in the ADR of the PR that writes the
value (C-8: "The owner's answers are recorded in the ADR of the PR
that writes them"). The cited lines, joined, must hold the entry's id
as a word and, outside the id, its value as written as a token of its
own, not part of a date or a decimal (`absent` for an absent entry);
any line holding "proposal" fails. Recording the answer in the same
PR is the rule; the check enforces only that the cited lines hold the
id and the value.

**Decision 10 — Classification is complete (C-7, S5).**
`infra/policy/schema-fields.json` is generated, never edited:
`node infra/policy/check-plan.ts --fields schema.json` prints every
leaf path of each type on `resource-types.json` from
`tofu providers schema -json`. CI's step gives the engine that schema,
and P7 refuses a leaf the list lacks and one the schema lacks, so a
provider upgrade fails until the list is regenerated and reviewed.
`time-fields.json` lists each type's time fields; `not-time.json`
lists, with a reason, each other leaf the widened name lint
(`TIME_LIKE`) flags. The lint reads the whole path, word by word, so
`backup_retention_settings.retained_backups` and
`lifecycle_rule.condition.age` are flagged, and a word starting
`stale`, `lock` or `date` is, so `cdn_policy.serve_while_stale` and
`locked` are. A flagged leaf in neither
list fails, as do a leaf in both, a `not-time.json` leaf the lint
does not flag, and a classified leaf not in the field list. A leaf of
the `timeouts` block is classified by P7 itself and listed nowhere.
Today `deletion_policy` and `disable_on_destroy` of
`google_project_service` are `not-time`; no field is a time field.

**Decision 11 — Coverage and values (C-6, F10, F11).** A time field
that is written, or planned not null or unknown, must have an entry,
so a field Google fills with a default is caught. A `value` entry must
be written in its resource block as a constant equal to the value, not
through a reference (the plan's JSON shows a local or an input only as
a reference), and planned equal to it on every instance; left
unwritten it fails. An `absent` or `fixed` entry fails if written. An
entry whose address is not declared, or whose path is not a time field
of its type, is stale and fails. A `timeouts` block, OpenTofu's own
wait for an apply step, is refused written or planned.

**Decision 12 — `disable_on_destroy` (P1).** P1 refuses a
`google_project_service` planned with `disable_on_destroy` other than
`false`, true or left out (planned null), so ADR-0212 Decision 6 holds
in the plan as well as in `apis.tf`. A change with no planned values,
such as a destroy, is refused as such. It is P1's, not P7's: it is the
API rule P1 already holds, and no time or owner value.

**Decision 13 — The CI step.** **Check the policies** also mounts
the provider's schema read-only and passes it to each run; its limit
stays the CTO's 3 minutes inside the owner's 20-minute job limit, and
`tests/container-images.test.ts` holds it word for word. A second
fragment, `timeouts.tf.fragment`, a listed API with a `timeouts`
block, must be refused by P7 alone. Still 11 checks.

**Decision 14 — Disguised keys in the preflight.** The Risks above
say the preflight reads a key "bare, quoted or templated". A quoted
key spelled with an escape (`"loc\u0061tion"`), a parenthesised
literal (`("location")`) and a partial template (`"${"loc"}ation"`)
passed it, and two rechecks then found templates spelling a key past
each fix: a nested `${` open across a line break, and the strip
markers. No root file uses a template or a heredoc, so the CTO's call
is to refuse them outright, on the raw text of every root file (its
`.tf` files, its lock file and `ci-fixture.tfvars`), comments
included: any `${` (so also `$${` and `${~`), any `%{` (so also
`%%{`), any `~}` and any `<<`, each refused as a template
interpolation, a template directive, a template strip marker or a
heredoc. So the Risks' "templated" key is refused, not read. With
these gone a quoted string cannot span lines and the line read's
quote parity is exact; a code line ending inside a string is still
refused, as a second guard. Each line is also read with each `\u` or
`\U` escape decoded and each parenthesised literal replaced by the
literal, and a `location` or `region` key found there must hold
`var.region` alone. HCL reads a line break inside parentheses as a
space, so a line that leaves a `(` open is also read joined to the
next, until it closes, and the same check applies to the joined
text. HCL reads a line break inside a for expression as a space too,
so a third recheck put a for expression's key on one line and its
`=>` on the next. A code line starting with `=>`, after comments are
cut, is refused ("a for expression's => not on its key's line"), so
a key and its arrow share a line, where the key is read with the
`=` of its `=>`. A quoted key and its `=` or `:` cannot be split by
a line break: an object constructor reads line breaks again, inside
a tuple, a call or a for expression too. The check reads the text
`var.region`, not the input it names, so an iterator named `var`,
which would shadow the input, is refused ("an iterator named var"):
`for var` or `for k, var` in a for expression, whatever the key
iterator's name and also across lines, and `iterator = var` in a
dynamic block. A literal `location` or `region` key in a for
expression is refused whatever its value, since its `=>` is never
`=` alone. **Still not read:** a key
computed by an expression, such as `(local.k)`,
`lower("LOCATION")`, `zipmap(["location"], ["US"])`, a `jsondecode`,
an index such as `["location"][0]`, a conditional, or a for
expression's key iterator, as the Risks say (TODO). The reading fails
closed: a function of a literal `"region"` before a conditional's `:`
is refused too, as is a quoted
key in a call spanning lines whose remaining text is more than
`var.region`.

**Correction to Decision 5.** "A function of `var.region` … passes
there" holds only for a function whose value on CI's fake region
equals that region, compared without case, such as
`upper(var.region)` or a `lookup` keyed on `zz-offline1`. One whose
CI value differs, such as `"${var.region}-b"`, is refused by P13's
planned check as well as by the preflight.

**Correction to Decision 1.** The engine now runs as
`node infra/policy/check-plan.ts <plan.json> <schema.json>` and exits
2 unless both files are named; `--fields <schema.json>` prints the
field list instead. A schema it cannot read as JSON is refused with
the fixed line `Refused: not a provider schema's JSON` and exit 1. It
has four rules, P1, P7, P12 and P13. A file that is no plan is still
refused by P1, P12 and P13; P7, with the owner's list empty and no
resource to read, has nothing in it to refuse.

**Correction to the Risks.** "A location written across lines is
refused, never read as one" no longer holds for a key across an open
`(`: such a key is read joined, and passes only when it holds
`var.region` (Decision 14).

**A further risk.** P7 decides that a field is written from the
plan's configuration, which leaves out a field written in a `dynamic`
block; such a field is read only through its planned value. So an
`absent` or `fixed` entry for it is not refused when it is written
there (TODO). No time field is listed today, so no entry can be
either.

**Measured.** On 2026-12-02, offline in an empty network namespace
with an empty `HOME`, OpenTofu 1.13.11 (zip SHA-256 equal to
`TOFU_SHA256`) and the provider's zip (SHA-256 equal to the lock
file's `zh:3d9eee56…7eb5c`): the root's plan and schema pass the
engine; the schema's `google_project_service` fields are
`schema-fields.json`'s; a `timeouts {}` block plans as an empty
expression and a planned object of nulls, and both fragments are
refused by their rule alone. With `disable_on_destroy` left out the
provider plans it null. The three disguised keys and the directive
each validate and spell `location` or `region` in `tofu console`, as
do `(`, `"location"`, `)` over three lines, `("location"` then `)`,
and `"${` then `"reg"}ion"`; `main`'s preflight passed them and this
one refuses them. `"loc${ # c` then `"a"}tion"` and `"reg${ // c`
then `"i"}on"` validate too and spell `location` and `region`; this
section's preflight without the line check passed both, and with it
refuses each as a line ending inside a string, while the
repository's own root still passes. A quoted string broken across a
line outside a `${` fails `tofu init` as an invalid multi-line
string. Then each recheck's case validates and spells `location`:
`"loc${"${ # c` then `"a"}"}tion"`, `"location ${~""}"`,
`"loc ${~"ation"}"`, `"location${""~} "` and a parenthesised heredoc
whose line is `location${""~}`; the previous commit's preflight
passed all five. `"$${x}"`, `"%%{x}"`, `<<EOT` and `<<-EOT` heredocs
and a `${` in a comment validate too. This section's preflight
refuses every one, each case in its test, while the repository's
own root, which holds none of these marks, still passes. An escape
starts no template: `"\u0024{local.b}"` is the text `${local.b}`,
and `\u0025{if true}` the text `%{if true}`, so no escape is
refused. Then the third recheck's for expressions each validate and
spell `location` or `region` in `tofu console`: a key alone on its
line with `=>` on the next, a key then `=>` on the next line, a key
in parentheses across lines with a comment line before `=>`, and
`"loc\u0061tion"` then `=>` on the next line; the previous commit's
preflight passed all four, as it did the same nested in a tuple or
in another for's value, and this section's preflight refuses each as
an arrow line. A key with its `=>` on its line and the value on the
next validates too and is refused as a location. `for var`,
`for k, var` and both with a line break after `for` or the comma
set a location from the iterator, and with `iterator = var` the
dynamic block's `var.region` is the iterator's (validation fails:
"Unsupported attribute"); each is refused as an iterator named
`var`. Probed and no gap: a quoted key with its `=` or `:` on the
next line, in an object alone or inside a tuple, parentheses, a
call, a conditional, a for expression's value or its collection,
fails to parse, as does a value on the line after `=`; an index or a
conditional key across lines in a for expression validates and is
computed, so not read. A template in the fixture or the lock file is
now refused. The repository's two for expressions
(`outputs.tf`, `variables.tf`) have no `=>` and its root still
passes.

**Left open.** Comparing clamd.conf keys and container environment
values (PT-10a8, PT-10a10); each later type's classification, written
with its type; the computed-key residual.
