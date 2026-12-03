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

## Decision 1 — Three monitoring types, no other

`resource-types.json` admits `google_monitoring_alert_policy`,
`google_logging_metric` and `google_monitoring_notification_channel`
(the plan's B-2). Every other monitoring type stays refused as not
listed: a dashboard, a group, an SLO, a service or custom service, a
metric descriptor and a monitored project. No monitoring resource is
declared in `infra/tofu/` by PT-10b2; the channels come in PT-10b3,
the metrics in PT-10b4 and the policies in PT-10b7 and PT-10b8.

## Decision 2 — An uptime check and a snooze are schedules

`google_monitoring_uptime_check_config` and `google_monitoring_snooze`
join `triggers`, so P1 refuses each as "a scheduler, trigger or event
type". An uptime check is a request Google would send our service on
a period of its own, a recurring call we would create; a snooze is a
time window. Under ADR-0054 Decision 7 neither is built (B-9). The
negative fragment `uptime-check.tf.fragment` must be refused by P1
alone through a real offline plan in CI, as `trigger.tf.fragment` is.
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
only sends email. It is allowed only while P17.1 holds every channel
to email and P17.4 holds every policy to those channels (C-10). Any
other channel (Pub/Sub, webhook, SMS, chat or a paging service), a
route from an incident to Pub/Sub, or any action an incident takes
needs a new ADR approved by the owner under ADR-0054 Decision 7.

## Decision 5 — P2 refuses a channel's `sensitive_labels`

`SECRET_FIELDS` gains `sensitive_labels`. A channel's token, password
and service key, and their write-only forms, sit inside that block,
and P2 reads top-level fields, so the block itself is refused,
written or planned set; an empty block list is not set (F12). An
email channel needs none. P2 already refuses an input marked
sensitive (F18).

## Decision 6 — P7: every leaf classified, threshold and severity the owner's

`schema-fields.json` is regenerated from the pinned provider 8.12.0
for the three types, and every leaf the name lint flags is classified
(F13):

- **The owner's** (`time-fields.json`), on `google_monitoring_alert_
  policy`: each condition's duration, window (`alignment_period`),
  `evaluation_missing_data`, `threshold_value`, `trigger.count` and
  `trigger.percent`, the denominator's window and
  `forecast_options.forecast_horizon`; the absence, MQL, PromQL and
  SQL conditions' time and threshold fields;
  `notification_rate_limit.period` and `renotify_interval`; and, by
  hand since the lint misses them, `alert_strategy.auto_close` (B-7)
  and `severity` (S9).
- **Not a time** (`not-time.json`, each with its reason): how a
  threshold condition's series are aligned, summed and grouped, its
  comparison and filter, the denominator's other fields, each type's
  `deletion_policy` and the channel's `force_delete`.

So P7 refuses any of the owner's fields written or planned without an
entry citing the owner's answer. `RULES.P7` adds "every alert
threshold and severity". The values are the owner's Q2 and Q3; they
enter `approved-values.json` in PT-10b7 and PT-10b8 only, after
ADR-0224 records the answers.

## Decision 7 — P13 names the three types global

The three types have no location: Cloud Monitoring keeps their
configuration, the recipients' addresses and the alert text with it,
globally. P13's code gates only Compute types by place, so it passes
them; `RULES.P13` now names them among the global types it admits
(F17). Whether the owner accepts that is their Q4, which blocks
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
  `home.arpa`; other inputs keep ADR-0221's rule (C-12).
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
  uptime check and a snooze refused by P1 as schedules; seven other
  monitoring types refused as not listed; the three admitted with no
  place, P13 included; `apis.json` eleven and a plan without the
  Monitoring API refused; a channel's `sensitive_labels` refused
  written, write-only or planned; a threshold, a duration,
  missing data, a forecast horizon, a severity and an `auto_close`
  each refused written with no entry; every flagged leaf of the three
  types classified, severity and `auto_close` by hand.
- The fixtures: `plan-good.json` gains the eleventh API's instance,
  `schema-good.json` the three types, cut from the offline schema.
- The infrastructure job's steps, run locally with no network and
  the pinned OpenTofu 1.13.11 and provider 8.12.0: the preflight, the
  plan with `workloads` on and off and each of the seven fragments'
  plans, `uptime-check` refused by P1 alone. Not in Docker: the plans
  and fragments took 16 s and the checks 4 s, against the steps'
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

- An unlisted monitoring type, an uptime check, a snooze, a channel's
  secret or an alert value with no owner's entry fails CI.
- Until P17 is built, only P1, P2, P7 and P13 read a monitoring
  resource. None is declared, and none is applied before G1.

## Risks

- **A monitoring resource added before P17** would pass with any shape
  those rules allow. Mitigation: PT-10b3 to PT-10b5 build P17 before
  any policy is written (PT-10b7), and review reads each.
- **The provider's schema changes on a pin bump**: the engine refuses
  any unlisted or unclassified field, so the lists are regenerated
  with it.
