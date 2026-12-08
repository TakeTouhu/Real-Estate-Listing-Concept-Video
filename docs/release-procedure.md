# Release procedure

**Target procedure: not in force until G1.** Nothing here has run. No
project, state bucket, pushed image, secret value or apply exists, and
none may be made before the owner's authorization A2 (G1, staging) or
A4 (G3, production). G2 (A3) is to automate this order later. Each
statement about the code describes `main` as PT-10a1 to PT-10a12b left
it (ADR-0212 and ADR-0214 to ADR-0220); every step is a target.
Each command shown is OpenTofu's or Google's documented form,
inferred and not run here: G1 confirms it. `<project-id>`,
`<region>` and `<domain>` stand for G1's values, which never enter the
repository.

The checks G1 makes on the way are in `docs/g1-check-list.md`, by id
(`G1-01` and so on). The ops job's own runs are
`docs/operator-procedures.md`'s.

## Who may do what

- **Deployers** build and push images, add secret versions, plan and
  apply, and run the migrate job. They work with their own Google
  identity; no credential is in the repository, an input file, a plan
  or the state. The code binds no person but the runners (P6, P8), so
  a deployer's permissions are granted outside it. Who the deployers
  are, and what they hold, is the owner's at G1 (Q13 names the state
  bucket "deployers only"; G1-07 reads their grants). The records
  already limit them:
  - a deployer who is not a runner holds no `run.jobs.run` or
    `run.jobs.runWithOverrides` on `vtv-ops-job`: nobody but the
    runners is given that permission (`operator-procedures.md`, "Who
    may run it"; ADR-0207 Q1). Run permission on `vtv-migrate-job`
    alone is what step 6 needs (inferred; G1-07);
  - a deployer who is not a runner reads no `vtv-ops-records`: only
    the owner reads that bucket, and the runners only through the
    view (C-23); the ops job's log is readable only by the people
    who may run it (`operator-procedures.md`, precondition 3).

  If a deployer's grants cannot be built so, it goes back to the CTO
  through a new ADR (`TODO.md`, "Open in PT-10a13").
- **The runners** (one or two, `var.ops_runners`): the owner and at
  most one delegate the owner names (ADR-0207 Q1). With `workloads`
  on, each holds the custom role `vtvOpsRunner` on `vtv-ops-job`
  alone and `roles/logging.viewAccessor` conditioned to the view
  `vtv-ops` alone (ADR-0220 Decisions 10 to 12). A runner runs the ops job,
  changing only its arguments (PT-10 Q11), and reads its receipt;
  nothing more. The role cannot run the migrate job, change or delete
  a job, or read a secret. Whether a runner may also be a deployer is
  the owner's, at G1 (G1-07).
- **Break-glass.** Every manual SQL statement and `migrate resolve` in
  production is a privileged action under `SaaSOperations.md`'s
  break-glass rule: explicit reason, highly restricted, fully audited,
  post-event review (ADR-0054 Decision 6; ADR-0193 Decision 5). A
  mistaken provision is approved by the owner case by case (ADR-0207
  Q6), and who holds production database access is the owner's (T15).
  Who authorizes any other break-glass act is named by no record
  (`TODO.md`, "Open in PT-10a13").

## Before every release

- **The commit.** The release is one commit of `main` on which CI's
  12 checks passed.
  *Amended in PT-11a5 (ADR-0227): 13 checks since PT-11a5,
  `checks-image` the 13th; every one must pass.*
- **The roll-back floor.** Production must not run a build older than
  the merge of PT-2d, `4c218694`. `TODO.md` ("Open in PT-1") names
  PT-1, PT-2c2, PT-3b1, PT-3b2, PT-3c, PT-9e and PT-2d as releases
  not to roll back past; PT-2d's is the latest of them. So the
  released commit, and any commit rolled back to, contains it:
  `git merge-base --is-ancestor 4c218694 <commit>` exits 0. Whether
  the production start (G5) adds PT-4 stays open there.
- **The input file.** One `.tfvars` file per environment, outside the
  repository, read in full before each plan. It holds every input of
  `infra/tofu/variables.tf`; none has a default (P12). Inputs are
  never given by `-var`: `-var=workloads=false` plans the string
  `"false"`, which P1 refuses (ADR-0219, Measured).
- **The tool.** OpenTofu 1.13.11, its zip checked against
  `TOFU_SHA256` in `ci.yml`, as CI does (ADR-0212 Decision 1).

## A release, step by step

1. **Images.** Build the four images from the released commit with
   the build command of their CI job: `apps/web/Dockerfile`
   (`web-image`), `infra/clamav/Dockerfile` (`clamav-image`),
   `packages/database/Dockerfile` (`migrate-image`) and
   `apps/ops/Dockerfile` (`ops-image`). Push each to the project's own
   repository, `<region>-docker.pkg.dev/<project-id>/vtv-images/`,
   whose tags never move (ADR-0215 Decision 3). Each input names its
   image by digest alone, `…@sha256:<64 hex digits>`, under that path
   (P11; ADR-0220 Decision 6). No worker image is pushed or named by
   an input; P11 refuses one (ADR-0220 Decision 6). The names below
   the repository are G1's (G1-35). A pushed image is built again,
   not the bytes CI built and scanned, so it is not "the image digest
   CI built" that `operator-procedures.md`'s precondition 1 asks for.
   How a pushed digest is tied to CI's build and scan is open for the
   CTO (G1-35; `TODO.md`, "Open in PT-10a13").
2. **Working copy and backend.** Copy `infra/tofu/` outside the
   repository: the preflight refuses a `.terraform` folder or state
   inside it. Add one file holding `terraform { backend "gcs" {} }`
   and give the bucket and an environment's prefix from a file also
   outside the repository (ADR-0212 Decision 3; C-2):
   `tofu init -input=false -lockfile=readonly
   -backend-config=<file>`. The lock file stays read-only.
3. **Plan.** `tofu plan -input=false -var-file=<input file>
   -out=<plan>`, then `tofu show -json <plan>` and `tofu providers
   schema -json`, each into a file outside the repository. No
   `-target`: CI's guard refuses it (ADR-0212 Decision 5), and this
   order never needs it.
4. **The engine on that plan.** From the released commit's checkout:
   `node infra/policy/check-plan.ts <plan.json> <schema.json>`. **As
   merged it cannot pass a real plan:** P12 holds every input to CI's
   fake fixture (ADR-0214 Decision 4). Which rules a real plan must
   pass, and how P15 reads a plan of an instance that exists, are open
   (G1-09). Until the CTO decides, no apply follows. The plan is also
   read by a person: it changes what the release changes and nothing
   else.
   *Amended in PT-10a14 (ADR-0221): the engine step is
   `node infra/policy/check-plan.ts <plan.json> <schema.json> --real`.
   In real-plan mode P12 refuses any fake value or shape of CI's
   fixture left in the input file instead of requiring the fixture;
   every other rule reads the plan as it reads CI's. What a plan of
   resources that already exist still meets is G1-09's: a refusal
   stops the release before any apply and goes back to the CTO.*
   *Amended in PT-10b3: P17 also reads real-plan mode, refusing a
   recipient under a reserved or local name (ADR-0223, "Built in
   PT-10b3").*
5. **Apply the migrate image alone.** The input file changes
   `migrate_image` and nothing else; steps 3 and 4 run on it, and its
   plan changes the migrate job alone. If the released commit changes
   `infra/tofu/` so that the plan changes anything else, the release
   stops before any apply: how such a release is ordered is open for
   the CTO (`TODO.md`, "Open in PT-10a13"). Then `tofu apply <plan>`.
6. **Run the migrate job.** `gcloud run jobs execute vtv-migrate-job
   --region=<region> --wait`. Only exit 0 lets the release go on. It
   is never retried: V14 is 0 retries, and a retry after a cut-off run
   meets `P3009` (ADR-0192 Decision 2). A run past V15's 1800 s is a
   cut-off run. Any other result stops the release, and the revision
   already serving keeps serving. Triage follows `migration-notes.md`,
   "Running migrations in production, and fixing forward": a migration
   is fixed forward, never rolled back (ADR-0193).
7. **Apply the web revision.** The input file now changes `web_image`,
   and `clamav_image` on a ClamAV re-pin; steps 3 and 4 run on it;
   then `tofu apply <plan>`. Cloud Run starts a new revision of
   `vtv-web`; its web container starts once clamd's startup probe
   passes (V5). `ops_image` changes in this apply too: the ops command
   reads the migrated schema, so it waits for step 6 like the web app
   (ADR-0192 Decision 2, read here for the ops image too; the CTO's
   to confirm). A ClamAV re-pin is the CTO's reviewed PR on the
   owner's Q8 cadence (weekly and at once on a ClamAV security
   release; the Node.js base monthly), never a timer, released
   through steps 1 to 7; when that cadence starts stays open
   (`TODO.md`, "Open in PT-10a8").

**Rolling back** the web app is step 7 with an earlier release's
digests, only when every migration since then says `Safe with the
previous build: yes` (ADR-0193 Decision 3) and the earlier commit
contains the floor. A migration is never rolled back.

**PT-2a's in-flight rows** (`TODO.md`, "Open in PT-2a"): the case
needs a rollout whose previous build predates PT-2a. The first
release comes after PT-2a and over no data, and the floor keeps every
later previous build after it, so the case cannot arise while the
floor holds. G2's rollout states its own handling.

## The first release: the bootstrap order (G1)

On a new project no image or secret version exists before the first
apply, so the input `workloads` (bool, no default) leaves the web
service, the load balancer, both jobs and the runners' two bindings
out of it (C-17; ADR-0219 Decision 1; ADR-0220 Decisions 1 and 11).
Staging is G1's project; production is G3's. Each is its own project,
with its own input file and state prefix (Q13).

1. **Before anything (Q13).** The project exists. The state bucket is
   made by a person, outside this code: versioning on, uniform access,
   public access blocked, deployers only (G1-01). The input file
   names the region, the domain, the environment and the runners;
   whether the project is in an organization is read (G1-02).
2. **The APIs first.** A deployer enables exactly the ten services of
   `infra/policy/apis.json` and reads them back as on (G1-03, G1-05).
   No resource but the default accounts' deprivileging waits for its
   API in code (ADR-0215 Decision 12; `TODO.md`, "Open in PT-10a4"),
   so this order is what keeps the first apply from meeting an API
   still off. The first apply then takes the ten
   `google_project_service` resources into its state (inferred).
   *Amended in PT-10b2 (ADR-0223): eleven, `monitoring.googleapis.com`
   added.*
   *Amended in PT-11b6b: twelve, `dns.googleapis.com` added.*
3. **The first apply, `workloads = false` in the input file.** It
   plans the APIs, the network and its peered range, the bucket, the
   registry, the nine secret containers with no version, the three
   accounts, the bucket role and the secret bindings, the default
   accounts deprivileged, the Cloud SQL instance and its database,
   the three log buckets, their sinks, the two `_Default`
   exclusions, the view and the two audit configs, and the runner role
   `vtvOpsRunner` with no binding. The four image inputs and
   `secret_versions` are still required and validated, but with
   `workloads` off no resource reads them (inferred from the code), so
   the first file holds them in their validated form, as CI's off
   plan does (ADR-0220 Decision 7). Steps 2 to 4 of a release apply
   to it.
   *Amended in PT-10a14 (ADR-0221 Decision 4): `--real` admits the
   digests of zeros only while `workloads` is off, so this first file
   passes the engine when each image input names the project's own
   registry path (`<region>-docker.pkg.dev/<project-id>/...`) with a
   digest of zeros; CI's strings themselves hold the fixture's project
   and region and are refused. The file that turns `workloads` on
   names the pushed images' digests.*
   *Amended in PT-11b4 (ADR-0228): ten secret containers, the tenth
   `database-server-ca`, with no version, and the three accounts'
   bindings to read it; `secret_versions` takes its key too.*
   *Amended in PT-11b6b: also the database's private Cloud DNS zone
   and its one `A` record, the instance's name and private IP, with
   no TTL written; the TTL is the owner's to give (`TODO.md`, "Open
   in PT-11b6b").*
4. **Hand steps on the database (G1).**
   - The `postgres` user gets a generated password, kept outside the
     repository (C-21; ADR-0216 Decision 9). The code writes no user
     and no password (P2).
   - **How a person reaches the private-IP instance is open** (C-17;
     ADR-0216, "Not decided here"; G1-13). The steps below wait for
     that decision.
   - The roles the three `database-url-*` secrets name, and a
     break-glass role, are made. The web and migrate roles' privileges
     are named by no record (G1-15).
   - `CREATE EXTENSION pgaudit;` and, on the break-glass role alone,
     `ALTER ROLE <break-glass role> SET pgaudit.log = 'all';`. The
     instance's flags keep `pgaudit.log` `none` for every other role
     (C-24; ADR-0217 Decision 3; G1-16).
5. **Secret versions.** A deployer adds one version to each of the
   nine containers, the value read from standard input, for example
   `gcloud secrets versions add <name> --data-file=-`: never on a
   command line, in the repository, the input file, a plan or the
   state (ADR-0215 Decision 9). The input file's `secret_versions`
   takes each version's number; the code reads a number, never
   `latest` (ADR-0219 Decision 3).
   *Amended in PT-11b4 (ADR-0228): a tenth container,
   `database-server-ca`, takes the database server's CA certificate;
   which certificate is the CA mode's (PT-11b6), and the command that
   reads it is PT-11b8's.*
   *Amended in PT-11b6 (ADR-0229): the mode is Google's shared CA,
   `GOOGLE_MANAGED_CAS_CA`, so the version holds that CA's
   certificate; the file, the command and the reading of its end date
   at each release are PT-11b8's.*
6. **Images.** Step 1 of a release, now that the registry exists. The
   input file takes the four digests.
7. **The second apply, `workloads = true` in the input file.** It adds
   the service, the load balancer, both jobs and the runners' two
   bindings. One switch makes the jobs and the service together, so
   the first web revision starts before any migration has run.
8. **The migrate job,** step 6 of a release, before anyone is sent to
   the service. Until `<domain>` resolves to the load balancer no
   certificate is issued and HTTPS fails (inferred), so no user
   reaches the first revision before this step (G1-26). Then the ops
   role gets exactly `infra/database/provision-subscription-grants.sql`
   (ADR-0206 Decision 4), whose tables exist only once the migrations
   have run, and `infra/database/revoke-public-temporary.sql` is
   applied to the database `vtavision` (ADR-0216 Decision 7), in
   that order, as CI's `production-mode` applies them; each file's
   header gives its `psql` line. Both wait on G1-13 too.
9. **DNS.** The owner's DNS points `<domain>` at the output
   `web_address` (`tofu output web_address`). Google issues the
   managed certificate `vtv-web-cert` only once that resolves
   (ADR-0219, "Built in PT-10a11"; G1-26).
10. **The G1 check list** runs (`docs/g1-check-list.md`).
    `docs/operator-procedures.md` stays a target until its
    preconditions hold.

## Open for G1

Each is in `TODO.md` ("Open in PT-10a13") or the check list:

- how a person reaches the private-IP instance (G1-13);
- which roles the web and migrate secrets name, and their privileges
  (G1-15);
- which rules a real plan must pass (G1-09);
  *amended in PT-10a14: real-plan mode is ADR-0221's, and what a plan
  with state still meets is G1-09's;*
- who the deployers are and what they hold, within the limits above,
  and whether a runner may also be one (G1-07);
- how a pushed image is tied to what CI built and scanned (G1-35);
- how a release whose commit changes `infra/tofu/` is ordered;
- the ops job's output also in `vtv-app-logs` for 30 days (G1-34);
- who authorizes a break-glass act other than a mistaken provision.

Two older G1 items wait here too: recording the migration production
holds, so CI upgrades from it (`TODO.md`, "Open in RD-10";
ADR-0191 Decision 1), and how Cloud Logging reads the `request` and `console`
lines (`TODO.md`, "Open in PT-7b2").

## Personal data in plans (PT-10b3)

*Added in PT-10b3 (ADR-0223, "Built in PT-10b3"; S6).* The input file
holds `alert_recipients`, the people who receive alert email: real
addresses, the owner's answer to Q1, never under `example.com` or a
reserved name, which the engine's `--real` mode refuses. It also
holds `ops_runners`. So the real plan file, its JSON from `tofu show
-json`, and the terminal output of `tofu plan` and `tofu apply` are
**personal data**:

- each is written outside the repository, as step 3 says, and is
  deleted once its step is done;
- none is attached to a ticket, a pull request, a chat or an email,
  committed, or copied into a log;
- what a person reports from them is the engine's own lines, which
  print an address of the plan but never a recipient, and the plan's
  resource addresses and actions, as CI prints them.

The state in the state bucket and Cloud Monitoring's own
configuration hold the addresses too, kept in the region and globally
(Q4). CI's plans hold only the fixture's fake addresses.
