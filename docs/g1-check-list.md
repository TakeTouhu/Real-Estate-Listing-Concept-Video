# G1 check list

**Targets, not in force until G1.** Nothing here has been checked:
no project exists, and every item needs the owner's authorization A2.
This list gathers what PT-10's records and `TODO.md` say G1 proves,
measures, reads or confirms: `TODO.md` "Open in PT-10a1" to "Open in
PT-10a12b", ADR-0212 and ADR-0214 to ADR-0220, the PT-10 decisions'
C-22 and its questions Q11 to Q13. `docs/release-procedure.md` says
when each runs.

Each item says what is checked, how (read-only where it can be),
what passes, what happens on failure, and where it comes from. A
failure never loosens a rule: it is the fallback its record names, or
it **goes back to the CTO through a new ADR**. A value of the owner's
list changes only with the owner's answer, in a reviewed PR. Commands
are Google's documented forms, inferred: G1 confirms each. G1 keeps
its readings outside the repository, with no secret, signed URL or
credential in them.

## Before and at the first apply

### G1-01. The state bucket and the backend

- **Checks:** the state bucket has versioning on, uniform access and
  public access blocked, and only deployers on its IAM policy; the
  backend reaches it from a file outside the repository.
- **How:** `gcloud storage buckets describe gs://<state-bucket>` and
  `get-iam-policy`; `tofu init` as `docs/release-procedure.md` step 2.
- **Passes:** all four settings as Q13 says; `init` completes with
  the lock file read-only.
- **On failure:** the bucket is corrected before any apply.
- **From:** Q13; C-2, C-21; ADR-0212 Decision 3; `TODO.md` "Open in
  PT-10a1".

### G1-02. Organization policies

- **Checks:** whether the project sits in an organization, and which
  policies apply to it.
- **How:** `gcloud resource-manager org-policies list
  --project=<project-id>`, read-only.
- **Passes:** the answer is recorded, and no policy refuses what the
  code plans.
- **On failure:** a policy that refuses a planned resource goes back
  to the CTO.
- **From:** Q13; ADR-0215, "Built in PT-10a5" Risks; ADR-0219
  Decision 9.

### G1-03. Enabled services against `apis.json`

- **Checks:** the project's enabled services against
  `infra/policy/apis.json`, before the first apply and after it. New
  projects start with some services on, and enabling one can turn on
  others.
- **How:** `gcloud services list --enabled --project=<project-id>`,
  read-only; `tofu output enabled_services`.
- **Passes:** each of the ten is on, and every other service on is
  recorded with the reason Google turned it on. This code enables no
  scheduler, event, task, workflow, function, build or messaging
  service; one of those found on is recorded with that reason and
  reported to the CTO, since a scheduler stays blocked (ADR-0054
  Decision 7). *Amended in PT-10b2 (ADR-0223): eleven,
  `monitoring.googleapis.com` added.*
  *Amended in PT-11b6b: twelve, `dns.googleapis.com` added.*
- **On failure:** an unexplained extra goes back to the CTO.
- **From:** C-22 (F21); ADR-0212 Decision 6; ADR-0214 Decision 3.

### G1-04. The network's ranges

- **Checks:** `10.8.0.0/24` for Cloud Run's egress and the `/16` of
  `vtv-private-services` are free and large enough.
- **How:** the first apply's result; `gcloud compute networks subnets
  list` and `addresses list --global`, read-only.
- **Passes:** both are made with no overlap.
- **On failure:** new ranges go back to the CTO.
- **From:** ADR-0215 Decision 1; `TODO.md` "Open in PT-10a4".

### G1-05. The APIs before the rest

- **Checks:** the first apply meets no API still off, with the ten
  enabled by hand first (`docs/release-procedure.md`, bootstrap
  step 2), and takes them into its state. *Amended in PT-10b2
  (ADR-0223): eleven, `monitoring.googleapis.com` added.*
  *Amended in PT-11b6b: twelve, `dns.googleapis.com` added.*
- **How:** the apply's output; a plan after it.
- **Passes:** no "API not enabled" error, and the next plan shows no
  change to `google_project_service`.
- **On failure:** a `depends_on` in code, the alternative `TODO.md`
  names, goes back to the CTO.
- **From:** ADR-0215, "Not decided here"; `TODO.md` "Open in PT-10a4".

### G1-06. The default accounts deprivileged

- **Checks:** the default Compute Engine account holds no Editor after
  the first apply.
- **How:** `gcloud projects get-iam-policy <project-id>`, read-only.
- **Passes:** no default account holds `roles/editor`.
- **On failure:** goes back to the CTO; ordering after the APIs was
  inferred to be enough.
- **From:** C-15 (S10); ADR-0215 Decision 12; `TODO.md` "Open in
  PT-10a5".

### G1-07. IAM against `iam.json`, and the deployers

- **Checks:** the project's, the bucket's and each secret's IAM policy
  against `infra/policy/iam.json`. P6 reads only the code's bindings,
  so a grant made by hand passes offline. The deployers' grants hold
  the release procedure's limits: a deployer who is not a runner
  holds no `run.jobs.run` or `run.jobs.runWithOverrides` on
  `vtv-ops-job` and reads no `vtv-ops-records`; whether a runner may
  also be a deployer is the owner's.
- **How:** `get-iam-policy` on the project, `gs://<project-id>-content`,
  each secret and each job, read-only; the permissions of each role a
  deployer holds.
- **Passes:** every binding is `iam.json`'s, a Google service
  agent's, or a deployer's grant the owner has named that stays
  within those limits.
- **On failure:** a hand grant is removed, or a reviewed change to
  `iam.json` goes back to the CTO. A deployer's grant that cannot be
  built within the limits goes back to the CTO through a new ADR.
- **From:** ADR-0215, "Built in PT-10a5" Risks; `TODO.md` "Open in
  PT-10a5"; Q13.

### G1-08. What Cloud Run needs

- **Checks:** Cloud Run pulls each image from `vtv-images` with its
  own service agent and no grant to a workload account; a private-IP
  Cloud SQL connection works without `roles/cloudsql.client`.
- **How:** the second apply's revision and a migrate job run.
- **Passes:** both work with `iam.json` as it is.
- **On failure:** either grant found needed is a reviewed change to
  `iam.json` (ADR-0215 Decision 11).
- **From:** ADR-0215 Decision 11; ADR-0220, "Not decided here";
  `TODO.md` "Open in PT-10a5".

### G1-09. A real plan and the engine

- **Checks:** which rules a plan of real inputs must pass. P12 holds
  every input to CI's fake fixture, so the merged engine refuses any
  real plan. P15 counts a stored `false`, `0` or `""` as set, which a
  plan of an existing instance may show. After each apply, a further
  plan shows no change.
- **How:** `node infra/policy/check-plan.ts <plan.json>
  <schema.json>` on the credentialed plan; `tofu plan` after apply.
- **Passes:** the CTO has named the rules first; they pass; the
  later plan is empty.
- **On failure:** no apply until the CTO decides, through a new ADR.
- **From:** ADR-0214 Decision 4 and "Not decided here"; ADR-0216,
  "Not decided here"; `TODO.md` "Open in PT-10a2"; the PT-10
  decisions' risk 5.
- *Amended in PT-10a14 (ADR-0221): the CTO half is settled. G1 runs
  `node infra/policy/check-plan.ts <plan.json> <schema.json> --real`:
  every rule applies, and P12 refuses any fake value or shape of CI's
  fixture instead of requiring it. What G1 still measures, each
  refusal going back to the CTO through a new ADR with nothing loosened
  in place: which stored `""`, `false` or `0` a plan of resources that
  exist shows where a rule refuses a value set (P1, P2, P3, P4 with
  G1-10, P5, P9, P15, P16); which time fields Google returns with no
  entry on the owner's list (P7, G1-30 among them); whether the
  instance's `server_ca_cert` reaches the plan as a PEM block (P2);
  that a person leaving `ops_runners` plans a binding destroyed, which
  P6 refuses; and that the plan after each apply is empty. The
  bootstrap's first file may hold digests of zeros while `workloads`
  is off (ADR-0221 Decision 4).*

### G1-10. The backend's `cdn_policy` after apply

- **Checks:** whether Google returns a default `cdn_policy` on the
  CDN-off backend `vtv-web-backend` once applied. Google plans it
  unknown, and P4 refuses one planned set.
- **How:** `gcloud compute backend-services describe vtv-web-backend
  --global`, read-only; the next plan through the engine.
- **Passes:** the next plan holds no `cdn_policy` P4 refuses.
- **On failure:** every later plan fails P4; how P4 reads it goes
  back to the CTO.
- **From:** ADR-0219 Decisions 10 and 11.

### G1-11. The backend's protocol and QUIC

- **Checks:** what Google sets for `protocol` (planned unknown) and
  `quic_override` (`NONE`), both unwritten.
- **How:** the same `describe`, read-only.
- **Passes:** recorded.
- **On failure:** writing either is the CTO's.
- **From:** ADR-0219, "Not decided here, by PT-10a11"; `TODO.md`
  "Open in PT-10a11".

### G1-12. The deletion guards in state

- **Checks:** the bucket, the instance, its database and both record
  buckets hold `deletion_policy = "PREVENT"` in state, and the
  instance both deletion guards.
- **How:** `tofu state show` on each, read-only.
- **Passes:** each holds it.
- **On failure:** goes back to the CTO.
- **From:** ADR-0215 Decision 2; ADR-0216 Decision 2; ADR-0217
  Decision 1; ADR-0220 Decision 13.

## The database

### G1-13. How a person reaches the private-IP instance (open)

- **Checks:** a decided method for a person to reach `vtv-postgres`,
  which has no public address and no Private Service Connect.
- **How:** not decided by any record; this list does not choose it.
- **Passes:** a method is decided before G1-15 and G1-16.
- **On failure:** the database hand steps wait.
- **From:** C-17; ADR-0216, "Not decided here".

### G1-14. The `postgres` password

- **Checks:** the `postgres` user has a generated password, kept
  outside the repository, and none is in code, an input, a plan or
  the state.
- **How:** set through Google's API by a deployer; P2 refuses a
  `google_sql_user` and a root password in code.
- **Passes:** as checked.
- **On failure:** the password is replaced.
- **From:** C-21 (S14); ADR-0216 Decision 9.

### G1-15. The roles and the grants files

- **Checks:** the ops role holds exactly
  `provision-subscription-grants.sql`, with `TEMPORARY` revoked from
  `PUBLIC` on `vtavision`; the web and migrate roles exist.
- **How:** catalog reads, `has_table_privilege` and the like,
  read-only, after the two files are applied.
- **Passes:** the ops role holds those privileges and `PUBLIC`'s
  defaults but `TEMPORARY`.
- **On failure:** the files are applied again. The web and migrate
  roles' privileges are named by no record: they go to the CTO
  before G1 (C-18 keeps the web role's narrowing later work).
- **From:** ADR-0206 Decision 4; ADR-0216 Decision 7; C-18;
  `docs/operator-procedures.md`, precondition 1.

### G1-16. pgaudit on the break-glass role

- **Checks:** with `pgaudit.log = 'all'` on the break-glass role
  alone, a setting change made inside the break-glass session, a
  `SELECT`, a write and a DDL statement are each recorded with
  `DATA_READ` alone, and reach `vtv-records`.
- **How:** one break-glass session doing each; read `vtv-records`.
- **Passes:** four entries, and none for any other role.
- **On failure:** a write not recorded sends `DATA_WRITE` back to the
  CTO; it is not turned on before.
- **From:** C-24 (S2); ADR-0217 Decision 3; `TODO.md` "Open in
  PT-10a7".

### G1-17. Disk and connections

- **Checks:** disk auto-resize has no limit; the tier's connection
  count against Prisma's pools across instances and jobs.
- **How:** `gcloud sql instances describe vtv-postgres`, read-only;
  the pools' sizes.
- **Passes:** the owner accepts the sizes.
- **On failure:** a limit or tier is the owner's (Q12).
- **From:** ADR-0216 Decision 3 and "Not decided here"; `TODO.md`
  "Open in PT-10a6".

## The logs

### G1-18. Every logging filter

- **Checks:** `vtv-records` keeps the migrate job's runs, the audit
  entries that start, change or delete it, every secret read and
  every pgaudit entry; `vtv-ops-records` the ops job's runs and audit
  entries; `vtv-app-logs` Cloud Run's entries, gone from `_Default`.
  Each sink into its own project's bucket needs no grant, its
  destination form is taken, and `cloudsql.googleapis.com` is the
  service whose entries arrive.
- **How:** one of each event; `gcloud logging read` on each bucket.
- **Passes:** each kind in exactly its buckets, as the filter test
  says, and nothing else.
- **On failure:** a reviewed change to `logging.tf` and
  `logging.json`.
- **From:** ADR-0217 Decisions 2 and 3, Risks; ADR-0220 Decision 13;
  `TODO.md` "Open in PT-10a7" and "Open in PT-10a12b".

### G1-19. No token URL kept

- **Checks:** no kept request log holds `token=` in its URL.
- **How:** a request to an upload link and a token page; read
  `_Default` and `vtv-app-logs`.
- **Passes:** neither entry is kept.
- **On failure:** a reviewed change to the exclusions.
- **From:** C-14 (S3); ADR-0217 Decision 6.

### G1-20. A token in `Referer`

- **Checks:** whether a token page's own requests carry its full
  address in `Referer`.
- **How:** open a token page; read its requests' entries in
  `vtv-app-logs`.
- **Passes:** no kept entry's `httpRequest.referer` holds `token=`.
- **On failure:** widening the filter is the CTO's call.
- **From:** ADR-0217 Decision 6; `TODO.md` "Open in PT-10a7".

### G1-21. What stays in `_Default`

- **Checks:** which break-glass entries (secret reads, pgaudit) and
  Cloud SQL database logs `_Default` keeps, 30 days in Google's
  global store.
- **How:** `gcloud logging read` on `_Default`, read-only.
- **Passes:** recorded for the CTO's two open calls.
- **On failure:** not a failure; the calls are the CTO's.
- **From:** ADR-0217 Decisions 4 and 5, "Not decided here"; `TODO.md`
  "Open in PT-10a7".

### G1-22. The runners read `vtv-ops` alone

- **Checks:** a runner reads the view `vtv-ops` through its one
  conditioned binding, and not `_Default`'s `_AllLogs`,
  `vtv-records`, `vtv-app-logs` or the bucket itself.
- **How:** as a runner, `gcloud logging read` on each.
- **Passes:** the view reads; every other is refused.
- **On failure:** goes back to the CTO through a new record;
  view-level IAM is the alternative the provider offers.
- **From:** ADR-0220 Decision 12; `TODO.md` "Open in PT-10a12b".

## The web service and the load balancer

### G1-23. The sidecar's probe and start order

- **Checks:** Cloud Run's TCP probe reaches clamd's loopback bind; the
  web container starts once it passes; a 1-vCPU clamd loads within
  V5's 180 s.
- **How:** the revision's start events and clamd's log.
- **Passes:** the revision is ready, and an upload is scanned.
- **On failure:** C-22's fallbacks, "no `TCPAddr`, no `ports`" or "no
  sidecar probe, scans fail closed until clamd answers", each through
  the CTO; a longer wait is the owner's (V5, V31).
- **From:** C-22 (F24); ADR-0219 Decision 4 and Risks; `TODO.md`
  "Open in PT-10a9" and "Open in PT-10a10".

### G1-24. 610 s against 620 s

- **Checks:** 5xx with `KEEP_ALIVE_TIMEOUT` at 620000 and without it,
  behind the proxies' 610 s.
- **How:** the same load both ways; count 5xx at the load balancer.
- **Passes:** no more 5xx with it than without.
- **On failure:** another value is the owner's (V2; Q6).
- **From:** Q6, Q9; ADR-0219 Decision 10 and Risks; `TODO.md` "Open
  in PT-10a10" and "Open in PT-10a11".

### G1-25. Port 80 and a POST

- **Checks:** `http://<domain>/` answers 301 to `https` on the same
  host, path and query; the app's forms post to `https` alone.
- **How:** `curl -sI http://<domain>/`; the forms' action.
- **Passes:** both.
- **On failure:** goes back to the CTO.
- **From:** ADR-0219 Decision 8; `TODO.md` "Open in PT-10a11".

### G1-26. DNS and the certificate

- **Checks:** `<domain>` resolves to `web_address`; `vtv-web-cert`
  is issued; HTTPS answers with the `MODERN` policy; no user reached
  the first revision before the migrate job.
- **How:** DNS lookup; `gcloud compute ssl-certificates describe
  vtv-web-cert --global`, read-only; one request.
- **Passes:** all.
- **On failure:** DNS is the owner's (T2).
- **From:** ADR-0219, "Not decided here, by PT-10a11"; `TODO.md`
  "Open in PT-10a11".

### G1-27. `run.app` off, and the invoker check off inside the VPC

- **Checks:** the `run.app` address does not answer; what a request
  from inside the VPC, such as a job's, reaches with no Google
  identity.
- **How:** a request to the service's own address; the jobs' reach.
- **Passes:** only the load balancer reaches the service from
  outside, and what the jobs reach is recorded.
- **On failure:** goes back to the CTO.
- **From:** ADR-0219 Decision 9; ADR-0220, "Not decided here";
  `TODO.md` "Open in PT-10a11".

### G1-28. Sizes and cold start

- **Checks:** with min instances 0, how long a first request waits
  for clamd after an idle period; CPU between requests.
- **How:** a request after idle; the revision's settings.
- **Passes:** the owner accepts the wait.
- **On failure:** min instances 1, Q12's alternative, is the owner's.
- **From:** Q12 (F14); ADR-0219 Decision 2 and Risks; `TODO.md`
  "Open in PT-10a10".

### G1-29. `FORWARDED_FOR_TRUSTED_ENTRIES`

- **Checks:** the count of `X-Forwarded-For` entries the front adds.
- **How:** a request from a known address; the app's view of it.
- **Passes:** the input `forwarded_for_trusted_entries` matches.
- **On failure:** the input file changes.
- **From:** `TODO.md` "Open in RD-7c"; PT-10 plan G-8.

## The jobs and the runners

### G1-30. No probe on a job

- **Checks:** Google sets no `startup_probe` on either job's
  container.
- **How:** `gcloud run jobs describe` on each, read-only.
- **Passes:** none set.
- **On failure:** its time values go to the owner.
- **From:** ADR-0220 Decision 5; `TODO.md` "Open in PT-10a12".

### G1-31. V13's 300 s and V15's 1800 s

- **Checks:** the ops run and the migrate run each end within their
  task timeout.
- **How:** each run's duration, read from the execution.
- **Passes:** recorded, each within its limit.
- **On failure:** another value is the owner's (Q10; ADR-0207 Q9).
- **From:** ADR-0220 Decision 4; `TODO.md` "Open in PT-10a12";
  `docs/operator-procedures.md`, precondition 2.

### G1-32. The runner permission names

- **Checks:** a runner with exactly `vtvOpsRunner`'s six permissions
  runs the ops job with arguments and reads its execution; whether a
  runner also needs to cancel a run.
- **How:** a staging run by a runner.
- **Passes:** it runs; any permission not needed is trimmed.
- **On failure:** if the custom role cannot run the job, G1 stops;
  it is never widened to a predefined role. A trim or an addition is
  a new record.
- **From:** C-16; ADR-0220 Decision 10; `TODO.md` "Open in
  PT-10a12b".

### G1-33. Overrides recorded

- **Checks:** a run with arguments and a run with an environment
  override are each recorded with their overrides and principal.
- **How:** both runs; read `vtv-ops-records` through `vtv-ops`.
- **Passes:** both shown, with what was overridden and by whom.
- **On failure:** G3 waits (Q11).
- **From:** Q11 (S1); ADR-0220 Decision 11; `TODO.md` "Open in
  PT-10a12b".

### G1-34. A refused run's record

- **Checks:** the record of a **refused** run holds the principal, the
  arguments and the exit code; the runners cannot delete or alter it;
  only they read the job's log, through the view. `vtv-app-logs`
  also keeps every `cloud_run_job` entry, the ops job's output
  included, for 30 days (ADR-0217 Decision 5), so it is a second copy
  of that log.
- **How:** a run refused on purpose; reads of `vtv-ops-records` and
  `vtv-app-logs` as a runner and as a deployer.
- **Passes:** all three, with no one but the runners reading the ops
  job's entries in `vtv-app-logs` either.
- **On failure:** arguments not recorded revisit the PT-9 plan's C9
  through a new ADR. A reader of the ops job's entries in
  `vtv-app-logs` who may not run it goes back to the CTO through a
  new ADR (`TODO.md`, "Open in PT-10a13").
- **From:** S9; ADR-0207; `docs/operator-procedures.md`,
  precondition 3.

## Images and cost

### G1-35. The pushed images

- **Checks:** the four inputs name images pushed to `vtv-images` by
  digest, under names G1 chooses, and how each pushed image relates
  to the one CI built and scanned.
- **How:** `gcloud artifacts docker images list
  <region>-docker.pkg.dev/<project-id>/vtv-images`, read-only.
- **Passes:** each digest is the input's; P11 passes.
- **On failure:** a mismatch is pushed again. A rebuilt image is
  not "the image digest CI built" of `operator-procedures.md`'s
  precondition 1, so that precondition stays unmet until the CTO
  decides how a pushed digest is tied to CI's build and scan, for
  example CI's SBOM and Grype scan run on the pushed digest before
  apply (`TODO.md`, "Open in PT-10a13").
- **From:** P11; ADR-0220 Decision 6; `TODO.md` "Open in PT-10a12".

### G1-36. Cost (T4)

- **Checks:** the cost of the service and sidecar, Cloud SQL, the load
  balancer, 7 years of records and every Data Access entry.
- **How:** the billing report after a measured period.
- **Passes:** the owner accepts it.
- **On failure:** the owner's (Q12, T4).
- **From:** Q12; ADR-0217, "Not decided here"; `TODO.md` "Open in
  PT-10a7".
