# ADR-0223 — Monitoring as code: three types, the eleventh API and P17

Status: Accepted (PT-10b2, 2026-12-03). The CTO's decisions for
PT-10b of 2026-12-03, row PT-10b2, and its calls C-2, C-3, C-5 to
C-10, C-12, C-14 and C-15. A milestone of production readiness, part 2,
approved by the product owner on 2026-11-26. It writes no owner value
and needs none of the owner's PT-10b questions Q1 to Q4; nothing is
added to `infra/approved-values.json`. No migration, no route, no
stored value, no CI workflow change; still 12 checks. ADR-0054,
ADR-0212, ADR-0214 and ADR-0221 are not edited.

Builds on: ADR-0054 Decision 7 (no scheduler or timer is activated),
ADR-0212 Decision 6 (the APIs this code enables), ADR-0214 (the
policy engine, its rule ids, P7 and the owner's list), ADR-0217 (the
app-log bucket and its 30 days), ADR-0221 (real-plan mode),
ADR-0222 (the two upload lines an alert can count).

## Context

PT-10b is to bring the upload path's failures to a person by email:
log-based metrics count app log lines, alert policies watch the
counts, and notification channels send the mail, all written as
OpenTofu code, checked offline on every pull request and applied by
no one before G1. The engine refused every monitoring type
(`resource-types.json` is an exact allowlist), and `apis.tf` enabled
ten APIs, not Cloud Monitoring's.

The engine refuses an allowed type whose fields are not listed and
any time-like field of it not classified, so a type cannot be
admitted without its fields. Every leaf under an alert's threshold
condition is time-like to the name lint, since `threshold` is one of
its stems. This record holds what PT-10b2 builds and the design of
P17, the rule that is to hold the monitoring resources, built in
PT-10b3 to PT-10b5 (C-2), so the engine exists before any owner value
is written. The owner's answers and the seven alerts are ADR-0224's.

PT-10b2 passed about 800 changed lines, so it split at the seam its
row names: the triggers, P2's field and P13's text (Decisions 2, 5
and 7) are PT-10b3's, under this record. The rest is still about 950
lines, `schema-good.json`'s cut of the three types 383 of them, which
the engine needs to admit them; keeping it so is the CTO's call.

## Decision 1 — Three monitoring types, no other

`resource-types.json` admits `google_monitoring_alert_policy`,
`google_logging_metric` and `google_monitoring_notification_channel`
(the plan's B-2). Every other monitoring type stays refused as not
listed: a dashboard, a group, an SLO, a service or custom service, a
metric descriptor, a monitored project, and, until Decision 2, an
uptime check and a snooze. No monitoring resource is declared in
`infra/tofu/` by PT-10b2, and a test refuses one there; the channels
come in PT-10b3, the metrics in PT-10b4 and the policies in PT-10b7
and PT-10b8.

## Decision 2 — An uptime check and a snooze are schedules (PT-10b3)

`google_monitoring_uptime_check_config` and `google_monitoring_snooze`
are to join `triggers` in PT-10b3, so P1 refuses each as "a scheduler,
trigger or event type"; until then P1 refuses each as not listed. An
uptime check is a request Google would send our service on
a period of its own, a recurring call we would create; a snooze is a
time window. Under ADR-0054 Decision 7 neither is built (B-9). The
negative fragment `uptime-check.tf.fragment`, PT-10b3's, is to be
refused by P1 alone through a real offline plan in CI, as
`trigger.tf.fragment` is.
Whether an outside "is the site up" check is wanted after G1, with its
period as the owner's value, is recorded in `TODO.md` (C-15).

## Decision 3 — `monitoring.googleapis.com`, the eleventh API

`apis.tf` and `apis.json` enable `monitoring.googleapis.com` with
`disable_on_destroy = false`, as the other ten. ADR-0212 Decision 6
named ten and is immutable, so this record holds the eleventh. G1
compares the project's enabled services with `apis.json` (G1-03); the
API's own G1 item is PT-10b6's.

## Decision 4 — The ADR-0054 Decision 7 reading, narrow

An alert policy is evaluated by Google, starts no work of ours and
only sends email. It is to be declared only once P17.1 holds every
channel to email and P17.4 every policy to those channels (C-10),
PT-10b3 and PT-10b5. Until then the engine admits the three types but
holds no channel's kind or policy's target, so none is declared. Any
other channel (Pub/Sub, webhook, SMS, chat or a paging service), a
route from an incident to Pub/Sub, or any action an incident takes
needs a new ADR approved by the owner under ADR-0054 Decision 7.

## Decision 5 — P2 to refuse a channel's `sensitive_labels` (PT-10b3)

`SECRET_FIELDS` is to gain `sensitive_labels` in PT-10b3. The pinned
provider takes a channel's token, password and service key, and their
write-only forms, in that block, or as keys of the plain `labels`
map, never both. P2 reads top-level fields, so the block itself is to
be refused, written or planned set; an empty block list is not set
(F12). A credential written in `labels` is not P2's: P17.1 holds
every channel to `type = "email"` with `labels` exactly
`email_address`, so no other key passes from PT-10b3. An email
channel needs no credential. P2 already refuses an input marked
sensitive (F18).

## Decision 6 — P7: every leaf classified, threshold and severity the owner's

`schema-fields.json` is regenerated from the pinned provider 8.12.0
for the three types, and every leaf the name lint flags is classified
(F13):

- **The owner's** (`time-fields.json`), on `google_monitoring_alert_
  policy`: the threshold condition's duration, window (`alignment_period`),
  `evaluation_missing_data`, `threshold_value`, `trigger.count` and
  `trigger.percent`, the denominator's window and
  `forecast_options.forecast_horizon`; the absence, MQL, PromQL and
  SQL conditions' flagged time and threshold fields;
  `notification_rate_limit.period` and `renotify_interval`; and, by
  hand since the lint misses them, `alert_strategy.auto_close` (B-7)
  and `severity` (S9).
- **Not a time** (`not-time.json`, each with its reason): how a
  threshold condition's series are aligned, summed and grouped, its
  comparison and filter, the denominator's other fields, each type's
  `deletion_policy` and the channel's `force_delete`.

So P7 refuses any of the owner's fields written or planned without an
entry citing the owner's answer, and still calls each "a time field".
`RULES.P7` adds "every alert threshold and severity". That holds for
the threshold and SQL conditions: the absence and MQL conditions'
unflagged `trigger.count` and `trigger.percent`, the MQL condition's
`evaluation_missing_data`, and a threshold an MQL or PromQL condition
writes in its query text are not P7's, since P17.4 (PT-10b5) refuses
those kinds of condition. The values are the owner's Q2 and Q3; they
enter `approved-values.json` in PT-10b7 and PT-10b8 only, after
ADR-0224 records the answers.

## Decision 7 — P13 to name the three types global (PT-10b3)

The three types have no location: Cloud Monitoring keeps their
configuration, the recipients' addresses and the alert text with it,
globally. P13's code gates only Compute types by place, so it passes
them; they are not in its `GLOBAL` set. In PT-10b3 `RULES.P13` is to
name them among the global types it admits (F17), and p13's own
comment to say why. Whether the owner accepts that is their Q4, which blocks
applying only.

## Decision 8 — P17, to be built in PT-10b3 to PT-10b5

`RULES.P17` and its list `infra/policy/monitoring.json` are to hold
which and how many monitoring resources exist (C-3): with `workloads`
on, exactly the listed metrics and policies and one channel per
recipient; with it off, none. Each `count` references `var.workloads`
alone, and a channel's `var.alert_recipients` too; never `for_each`.
P1 keeps only the type list and the triggers. Each new fragment trips
one rule.

- **P17.1, channels (PT-10b3).** `type = "email"`; `labels` exactly
  `email_address` from `var.alert_recipients` and `count.index` alone,
  never a constant; no `sensitive_labels`; `enabled` not false; texts
  as listed. In real-plan mode it refuses a recipient's host under
  `test`, `example`, `invalid`, `localhost`, `local`, `internal` or
  `home.arpa`; other inputs keep ADR-0221's rule (S2, C-12).
- **P17.2, counters (PT-10b4).** Exactly the listed metrics,
  project-scoped with no `bucket_name` (C-5); `DELTA` `INT64`
  counters with no value extractor, bucket options or `disabled`;
  labels `code` or `route` alone, each extracted from `jsonPayload`.
- **P17.3, filters (PT-10b4).** Each filter equals its listed one and
  names `resource.type`, the service, a component and `severity`
  (C-14); a list test refuses any other field. Each counted code is
  listed as outage or content, and a test holds the lists equal to
  the app's codes (C-7).
- **P17.4, policies (PT-10b5).** Exactly the listed policies, each with
  its listed severity; one threshold condition, `ALIGN_DELTA` and
  `REDUCE_SUM` (B-8); no absence, log-match, MQL, PromQL, SQL,
  forecast or denominator; the filter whole, naming `metric.type` and
  `resource.type = "cloud_run_revision"`, built by `format()` or
  `join()` (C-8); `notification_channels` exactly the reference
  `google_monitoring_notification_channel.alert` (C-6); every text as
  listed, no subject, link or user label (C-9).
- **P17.5, what Google refuses (PT-10b5).** A duration not in whole
  minutes, a window under 60 s or over 90,000 s, a missing-data rule
  with a duration under 60 s, an `auto_close` under 1,800 s, more than
  16 channels, a filter over 2,048 characters: each fails before any
  apply.
- **P17.6, the runbook exists (PT-10b5).** Each policy's
  documentation names a heading found in
  `docs/operator-procedures.md`; the runbooks are PT-10b6's.

## Measured

- `tests/infra/policy.test.ts`, "the monitoring types (PT-10b2)": an
  uptime check, a snooze and seven other monitoring types refused by
  P1 as not listed; the three admitted with no place; none of them
  declared in `infra/tofu/`; `apis.json` eleven and a plan without the
  Monitoring API refused; a threshold, a duration, a window, missing
  data, a count of series, a forecast horizon, a severity, an
  `auto_close` and a notification rate each refused written with no
  entry; every flagged leaf of the three types classified, severity
  and `auto_close` by hand, and the fields not the owner's exactly the
  listed ones.
- The fixtures: `plan-good.json` gains the eleventh API's instance,
  `schema-good.json` the three types, cut from the offline schema.
- The infrastructure job's steps, run locally with no network and
  the pinned OpenTofu 1.13.11 and provider 8.12.0: the preflight, the
  plan with `workloads` on and off and each of the six fragments'
  plans, each refused by its rule alone. Not in Docker: the plans
  and fragments took 14 s and the checks 3 s, against the steps'
  5-minute and 3-minute limits; CI's own times are read on the pull
  request (F16).

## Not decided here

- The owner's Q1 to Q4: recipients and who reads the app logs,
  severities and which alerts, windows and thresholds, and the global
  configuration; each value waits for ADR-0224.
- After G1, recorded in `TODO.md` (C-15): an uptime check, an alert on
  page-policy reports, ClamAV memory and Cloud SQL capacity alerts.
- Who may write channels, policies and log metrics (G1-43, S3), and
  the G1 items G1-37 to G1-46: PT-10b6's.

## Consequences

- An unlisted monitoring type, an uptime check and a snooze among
  them, or an alert value with no owner's entry fails CI. A channel's
  secret does not yet: P2 refuses `sensitive_labels` from PT-10b3, and
  P17.1 a credential in `labels`.
- Until P17 is built no rule holds a monitoring resource's shape; the
  generic checks of P1, P2, P5, P7 and P13 read it. None is declared,
  a test refuses one in `infra/tofu/`, and none is applied before G1.

## Risks

- **A monitoring resource added before P17** would pass with any shape
  those checks allow, a channel holding a credential included.
  Mitigation: a test refuses any of the three types in `infra/tofu/`
  until PT-10b3 builds P17.1 with the channel; PT-10b3 to PT-10b5
  build P17 before any policy is written (PT-10b7), and review reads
  each.
- **The provider's schema changes on a pin bump**: the engine refuses
  any unlisted or unclassified field, so the lists are regenerated
  with it.

## Built in PT-10b3

*Added in PT-10b3, 2026-12-03: the alert recipients as an input, the
email channels and P17.1, with Decisions 2, 5 and 7, moved here at
PT-10b2's seam. No new record: the CTO's decisions give PT-10b3 none.
No owner value is written and none of Q1 to Q4 is needed; nothing
joins `infra/approved-values.json`.*

- **The input.** `alert_recipients`, a list of 1 to 16 different
  addresses, each `name@host` with no prefix, space, `/` or `:`, no
  default and not marked sensitive (P2 refuses a sensitive input). CI's
  fixture holds `alerts@example.com` and `alerts-2@example.com`, under
  RFC 2606's name, so the plan has two channels (C-6). P12 lists it
  and holds CI's plan to those two.
- **The channels.** `infra/tofu/monitoring.tf` declares
  `google_monitoring_notification_channel.alert`, counted
  `length(var.alert_recipients)` while `var.workloads` is on and 0 off
  (C-3), `type = "email"`, its one label `email_address` from
  `var.alert_recipients[count.index]`, the display name
  `vtv-alerts-<n>` by `format()` and a constant description. Counted,
  never `for_each`, so no address is in a resource's address. Nothing
  is applied before G1; whether creating one sends mail is G1's.
- **P17.1** (`RULES.P17`, `infra/policy/monitoring.json`): the input
  holds 1 to 16 different `name@host` addresses; each channel is
  declared at the one listed address, its `count` from `var.workloads`
  and `var.alert_recipients` alone, no `for_each`, `type` written
  `email`, `labels` from `var.alert_recipients` and `count.index`
  alone, so never a literal; no `sensitive_labels` or `user_labels`;
  `enabled` not false. With `workloads` on one channel is planned per
  recipient, none off, each email, its labels `email_address` alone and
  its own recipient's, so a credential in `labels` is refused, and its
  display name and description as listed (C-9). In real-plan mode it
  refuses a recipient under `test`, `example`, `invalid`, `localhost`,
  `local`, `internal` or `home.arpa` (S2); P12 still refuses the
  fixture's recipients there, as any input's `example.com`. It prints
  no address. P17.2 to P17.6 stay PT-10b4's and PT-10b5's.
- **Decision 2.** `resource-types.json`'s `triggers` gains
  `google_monitoring_snooze` and
  `google_monitoring_uptime_check_config`; the fragment
  `uptime-check.tf.fragment` is refused by P1 alone through a real
  offline plan.
- **Decision 5.** `SECRET_FIELDS` gains `sensitive_labels`: P2 refuses
  the block written or planned set, and passes an empty block list.
- **Decision 7.** `RULES.P13` names the alert policy, the log-based
  metric and the notification channel among the global types, and
  p13's comment says why; its code is unchanged.
- **The fragment** `channel-literal.tf.fragment`: a second channel
  whose address is a literal, refused by P17 alone.
- **Documents.** `docs/release-procedure.md` gains the rule that a real
  plan, its JSON and the terminal output of `plan` and `apply` are
  personal data (S6), and `tests/README.md` the fake-data rule (S12).

**Measured.** The infrastructure job's steps, run locally with no
network and the pinned OpenTofu 1.13.11 and provider 8.12.0, not in
Docker: the preflight, the plan with `workloads` on (two channels) and
off (none), and each of the eight fragments, each refused by its rule
alone; the plans and fragments took 18 s and the checks 4 to 5 s,
against the steps' 5-minute and 3-minute limits; CI's own times are
read on the pull request. Still 12 checks. The PR is about 790
changed lines, every file counted, `plan-good.json` too, below the
800 at which it would split, so it was not split.

## Built in PT-10b4

*Added in PT-10b4, 2026-12-03: the six counters, P17.2 and P17.3. No
new record: the CTO's decisions give PT-10b4 none. No owner value is
written and none of Q1 to Q4 is needed: a counter has no threshold.*

- **The counters.** `monitoring.tf` declares M1 to M6, each counted
  `var.workloads ? 1 : 0` (C-3): `vtv-scan-failures`,
  `vtv-upload-request-failures`, `vtv-malware-found`,
  `vtv-image-failures`, `vtv-leftover-objects` and
  `vtv-email-failures`. Each is project-scoped, with no `bucket_name`
  (C-5), a `DELTA` `INT64` count with no value, labelled by `code`
  (M1, M5, M6), `route` (M2) or nothing (M3, M4). Each filter, built
  by `join()`, names `resource.type`, the service `vtv-web`,
  `severity` and the component (C-14), then the line's constant
  message (M1, M2, M6) or code (M3 to M5, F15).
- **M2** (C-4) counts "A request failed" on the four upload routes and
  "Next.js answered a request that failed" on the three that read the
  session before their `try`, never on the signed `PUT`.
- **The codes** (C-7). M1 leaves out `CLAMAV_LIMITS_EXCEEDED` and keeps
  `CLAMAV_IDLE`; M6 leaves out `EENVELOPE`. `monitoring.json` lists
  each of their codes as outage or content; a Node.js transport code
  (`E*`) and the fallbacks `UNEXPECTED` and `UNKNOWN` are outage.
- **P17.2 and P17.3.** Each counter at a listed address, its `count`
  from `var.workloads` alone, no `for_each`; with `workloads` on each
  listed one planned once, none off; its listed name, in the project,
  no `bucket_name` written or planned, not disabled, one `DELTA`
  `INT64` descriptor, no value extractor, bucket options, description
  or display name, its labels exactly the listed ones, each a
  `STRING` extracted from its own field, and its filter
  `monitoring.json`'s, whole.
- **The tests.** `tests/infra/policy.test.ts`, "the counters
  (PT-10b4)": a refusal for each check, and a list test that each
  listed filter starts with the service, severity and component and
  names no field but the listed ones, by `=` alone, shown to refuse
  eight changed filters. `tests/infra/monitoring-sources.test.ts`: in
  the files `monitoring.json` names, each counter's messages or code
  constants, each logged by the logger created with its component
  (for M3 to M5, the `log` that `property.ts` gives the class), and
  M2's routes, the three uncaught ones reading the session before
  their `try`; and M1's and M6's lists
  equal to the codes `ClamAvFailureCode`, `LOGGED_CODES` and the three
  fallbacks name, so a new code fails until it is classified.

**Measured.** The infrastructure job's steps, run locally with no
network, the pinned OpenTofu and provider, not in Docker: the
preflight, the plan with `workloads` on (six counters) and off
(none), each of the eight fragments refused by its rule alone; 19 to
21 s and 5 s against the steps' 5 and 3 minutes. Thirty-nine
mutations, each applied alone, were each caught by a test: 22 of
P17.2's and P17.3's checks, 15 of the lines, loggers, routes and code
lists the source test reads, and 2 of `monitoring.json`. Before
review, the source test passed with the session read renamed; it now
requires the read. The PR is 868 changed lines, every file counted:
797 before review, unsplit; the review's fixes took it past 800.

## Built in PT-10b5

*Added in PT-10b5, 2026-12-03: P17.4 to P17.6, the engine's checks of
alert policies, on fixture policies alone. No new record: the CTO's
decisions give PT-10b5 none. No policy is declared in `infra/tofu/`
and `monitoring.json` lists none; PT-10b7 and PT-10b8 add them. No
owner value is written and none of Q1 to Q4 is needed: every
threshold, window, duration, auto-close and severity in this PR is a
test fixture's; the number and durations differ from the CTO's
proposals.*

- **The list.** `monitoring.json` gains `policies`, empty. Each entry
  is to be keyed by its address and hold an id, the policy's and its
  condition's display names, the severity, the metric (a listed
  counter's address or a built-in metric type), the filter and the
  documentation's content, each whole as lines.
- **P17.4.** A policy not listed is refused, and so is any planned
  absence, log-match, MQL, PromQL or SQL condition, listed or not. A
  listed one is declared with its `count` from
  `var.workloads` alone, no `for_each`, `notification_channels`
  exactly the reference `google_monitoring_notification_channel.alert`
  (C-6), so an index such as `alert[0].name` is refused, and its filter
  from its listed counter alone, or from no resource for a built-in
  metric. With `workloads` on each is planned once, none off. Planned,
  it is in the project, with its listed display name and severity,
  `OR`, enabled, no user label; one threshold condition of the listed
  name, `COMPARISON_GT`, one `ALIGN_DELTA` and `REDUCE_SUM` aggregation
  with no grouping (B-8), no denominator, forecast or trigger, and the
  listed filter whole (C-8); one documentation block, the listed
  content in Markdown, no subject or link (C-9); and an alert strategy
  prompting on `OPENED` and `CLOSED` alone, with no rate limit or
  repeat notice.
- **P17.5, each limit and its source.** Each fails before any apply,
  on a listed policy's planned values, owner's values included:
  - a filter over 2,048 characters, or naming no `metric.type` or no
    `resource.type`: the alertPolicies REST reference, read by the
    CTO on 2026-12-03 (decisions F4);
  - a duration not whole minutes; a window under 60 s or over
    90,000 s; `evaluation_missing_data` with a duration under 60 s;
    more than 16 channels, the planned list's length, or the channel's
    planned instances while the list is unknown: the provider's
    schema 8.12.0 and Google's documentation as the platform research
    records them, each planned with exit 0 in its lab (research 2.1,
    2.2, 7.3);
  - an `auto_close` under 1,800 s: the research states it for
    log-based alerts (2.4, 7.3); holding a threshold policy on a
    counter to it is the plan's 17.5 and Decision 8's reading
    (inferred). An unwritten one passes: Google's default is 7 days.
  None was re-read for this PR. A duration, window or `auto_close`
  not written as `<seconds>s`, or a duration or window left
  unwritten, is refused as such and held to no limit: P17.5 reads
  that form alone (this PR's choice).
- **P17.6.** One line of each listed policy's documentation reads
  `Runbook: docs/operator-procedures.md, "<heading>".` and the heading
  is the text of an ATX heading line of that file: `#` to `######`,
  a space or tab, the text, any closing `#` run dropped. Lines from
  a fence line (three or more backticks or tildes) to the next are
  skipped, and a setext heading is not read. The file is read from
  the repository as the engine reads its other files (CI mounts it).
  No alert heading exists there; the runbooks are PT-10b6's.
- **The fragment** `log-match.tf.fragment`: a policy with one
  log-match condition and no time field, refused by P17 alone. Nine
  fragments in all. Unlisted, it would be refused even without the
  log-match ban; the ban itself is held by the suite's cases on a
  listed fixture policy.
- **The tests.** `tests/infra/policy.test.ts`, "the alert policies
  (PT-10b5)": the good plan with two fixture policies, one on the
  counter M1 and one on Cloud Run's built-in request count, and the
  engine's lists with those two listed, their owner's entries cited
  from a record of the tests' own, and a runbooks' file holding their
  heading. They pass every rule, and each check's refusal is shown.
  The fixture's entries in the plan were shown equal, once in this
  PR's lab, to the offline plan of the same two policies in HCL.

**Measured.** The infrastructure job's steps, run locally with no
network, the pinned OpenTofu 1.13.11 and provider 8.12.0, not in
Docker: the preflight, the plan with `workloads` on and off, each
passing P1 to P17, and each of the nine fragments refused by its rule
alone; 21 to 22 s and 5 s against the steps' 5 and 3 minutes. The
log-match fragment's plan passed every rule before this PR.
Forty-nine mutations, each applied alone, were each caught by
`tests/infra/policy.test.ts` on the tree before review: 35 of P17.4's
checks,
10 of P17.5's, 3 of P17.6's and 1 of `monitoring.json`. A first run
left one alive, a counter policy's filter written as a constant; a
case now refuses it. The PR is about 680 changed lines, every file
counted, over the 600 aimed at: the test builds the two fixture
policies, declared and planned, in about 70 lines, and the cases
that catch each mutation add the rest. It stays under the 800 at
which it would split, so it was not split.

*Amended at review in PT-10b5:* the boundaries of P17.5 are now
pinned, a duration, window or `auto_close` in another form has its
own refusal, P17.6 skips fenced blocks and drops a closing `#` run,
and the fixture's two ids differ. On the tree after review, 69
mutations, each applied alone, were each caught by
`tests/infra/policy.test.ts`: the 49 above, six re-anchored to the
changed lines, and 20 more, 17 of P17.5's limits, forms and
inequalities, 2 of P17.6's fences and closing run and 1 of the
fixture's distinct ids. The mutation of `duration % 60 !== 0` to
`> 0` is not among them: with the form refused first it is
equivalent. A recheck then found three behaviours above held by no
test: a tilde fence skipped, a space required after the `#` run, and
an `auto_close` planned as null passing. Three cases now pin them,
and each of those three mutations, applied alone, was caught. The PR
is 813 changed lines, every file counted: about 680 before review,
797 after it, past the 800 at which it would split; the CTO accepts
it unsplit, since the cases only pin what this section states.
