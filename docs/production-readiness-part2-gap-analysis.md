# Gap analysis — production readiness, part 2

Base: `main @ 460931a` (PR #219, RD-11c, the completion report of part 1).
Plan: `/mnt/project-files/cto/part2/proposal.md`, approved by the product
owner on 2026-11-26 at 04:38Z. Its milestones merge under the product
owner's standing approval of 2026-11-16 08:08Z: once CI is green on the
head, an independent review finds nothing blocking and no thread is open.
What the plan leaves BLOCKED stays BLOCKED until it is explicitly
authorized (ADR-0054 Decision 7): paid provider and moderation calls and
their keys, deploys, and the production scheduler.

The plan works toward Phase 7's scope (`docs/Roadmap.md`) but is not the
whole phase, so it receives no `phase-N-complete` tag.

## What the plan must reach

First, what production uploads need: an organization with no plan cannot
upload, and each organization has a storage cap with warnings at 80% and
90% and, at 100%, no new upload or video start (the product owner's
decision of 2026-11-26 at 00:15Z). Then the cloud setup as code, checked
offline, the operator tools production needs, and what part 1 left open.
Whether production opens for uploads before video generation exists is
the product owner's decision, not this plan's.

Second, the generation runtime behind the provider-neutral port, proven
against local stand-ins and not turned on: polling, bounds so a Unit is
never held forever, moderation refusal that consumes no Unit, the internal
recovery budget, defect records, operator recovery and cost inputs.

## What the base does

| Area | State on `460931a` | Where |
| --- | --- | --- |
| Upload with no plan | allowed (*refused at the link, the retry and the completion since PT-1, ADR-0194, and audited; the storage cap, the row-aware `PUT` (PT-2c) and the panel disabled with no plan (PT-5c) are to come, and both launch gates are complete in code only once PT-2a to PT-5c, PT-3c included, have merged*) (*since PT-2c1, every store has a create-only write that the row-aware `PUT` is to use; the `PUT` itself is PT-2c2's*) (*since PT-2c2, ADR-0197, one link writes once, only for a waiting photo and no more than declared; a retry deletes the stored original first; the residue goes to the data-lifecycle reconciliation*) (*since PT-5c, the upload panel is disabled with no plan for a member holding `asset.upload`, with the server's own refusal; the server still refuses on its own*) | `packages/domain/src/property/asset-service.ts:82-139` |
| Storage quota | no catalog field, no usage figure, no declared size kept, the original's size lost (*since PT-2a, ADR-0195 and migration 36, each photo keeps its declared, original and thumbnail sizes; nothing counts them yet, and the catalog field, the usage figure and the cap are PT-3a to PT-5c's*) (*since PT-2b, ADR-0196, an upload's rejected or quarantined original is deleted once its status is written (Q17); a `FAILED` photo's original and a review-rejected photo's files stay until Owner call 2 is answered*) (*since PT-3a, ADR-0198, the catalog holds each plan's cap in bytes and one statement reads an organization's usage, with the 80/90/100 standing and the upload comparison as pure functions; a review-rejected photo counts as `READY` and a `FAILED` one 0 until Owner call 2 is answered; nothing refuses or shows yet (PT-3b1 to PT-5c), and the large-organization measurement is PT-3a2's*) (*since PT-3a2, ADR-0199 and migration 37, the usage read is measured on a large organization and has an index of its own; its video part and any time bound stay open*) (*since PT-3b1, ADR-0200, an upload link and a `FAILED` photo's retry are refused past the plan's cap under the organization's row lock, answered `STORAGE_FULL` with no figure and audited; completing a `FAILED` photo and the admission at `READY` are PT-3b2's*) (*since PT-3b2, ADR-0201, a `FAILED` photo's completion and the `READY` write are admitted under the same lock, the latter at the photo's final size, and bytes past the declared size are rejected; photos no longer take usage past the cap, and the video start's block and the notices are PT-4's and PT-5c's*) (*since PT-3c, ADR-0202, a member deletes a photo in any status or a Property from the Property page, by `asset.delete` or `property.delete` and Property-rooted reach, audited; deleted content stops counting, and a deleted Property's waiting video returns its Unit; restore, trash preview and physical deletion wait on Owner call 1*) (*since PT-3c2, ADR-0202 Decision 5, a Property's status, its photos' deletion requests and its audit entry commit in one transaction, so a failure leaves none of them*) (*since PT-4, ADR-0203, a video start is refused at or above the plan's cap before its Unit period is opened, audited as `generation.start_refused`; admitted videos continue, and the paid regeneration's and charged recomposition's positions are open in TODO*) (*since PT-5a, ADR-0204, the Units page shows the usage figure to an `OWNER`, `ADMIN` or `BILLING` member, by role, never by a grant; viewing writes nothing; the notices and the blocked upload control are PT-5c's*) (*since PT-5c, closed in code: the dashboard and the Property page show the 80% notice to an `OWNER` or `ADMIN` and the 90% and Full notices to them and every holder of `asset.upload`, read on each render with no figure, and the upload panel is blocked at 100% for a member holding `asset.upload`; the +50 GB blocks (Q11), email notices (Q9), Enterprise per-contract caps (Q15), the contract's end and Owner calls 1 and 2 stay open; see `docs/launch-gates-completion.md`*) (*since PT-9c2, ADR-0207, Owner calls 1 and 2 are answered: deletion launches with PT-3c's departures and the trash lifecycle is not a launch gate; a review-rejected photo stays as built; a `FAILED` photo's original is to be deleted, PT-2d's*) (*since PT-2d, ADR-0211, a photo whose image could not be processed has its original deleted once `FAILED` is written and is sent again through a new link; after a scanner outage the original is kept; neither counts*) | |
| Production video start | not built; the start route answers "not found" outside the fake kit (*since PT-9e, ADR-0210, additional Unit purchases are closed where the configured or the ambient `NODE_ENV` is `production`, where the fake kit is refused, until generation is activated (ADR-0207, Q7)*) | `apps/web/src/lib/generation-start.ts:19-25` |
| Infrastructure code, deploy | none; CI's image guard bans push and secrets (*the ops image, `provision-subscription` bundled as its entrypoint with the Prisma client and one engine, built, checked offline and scanned in its own job, the tenth check, never pushed, since PT-9b, ADR-0206; how PT-10 is to run it, arguments only, is ADR-0206 Decision 4, and who may run it is the owner's Q1*) (*since PT-9c1, one grants file, `infra/database/provision-subscription-grants.sql`, holds the ops role's privileges for CI and PT-10, and `production-mode` gives its plan through the image as a role of the run alone holding exactly those, written, replayed and refused; the production role and job are PT-10's*) (*since PT-9c2, `docs/operator-procedures.md` is the target procedure for the production job, not in force until PT-10 and G1 provide it; who may run it (Q1), its retries and timeout (Q9) and the other owner questions of PT-9 are answered, ADR-0207*) (*since PT-9d1, ADR-0208 and migration 38, `provision-subscription` records an Enterprise plan's agreed monthly amount, tax-exclusive and at least ¥1, required for Enterprise and refused for the other plans; counting it is PT-9d2's and showing it PT-9d3's, and Enterprise is provisionable in production once both PT-9d1 and PT-9d2 merge*) (*since PT-9d2, the revenue reader counts that amount plus the cycle's non-cancelled Unit purchases, and a cycle with none stays unknown; the guard stays dormant*) (*since PT-9d3, ADR-0209, the Units page shows a holder of `unit.view` and `billing.view` that amount in place of the ¥298,000 list price; a row with none keeps the list price*) (*since PT-10a1, ADR-0212, `infra/tofu/` pins OpenTofu 1.13.11 and the Google provider 8.12.0, has no backend and enables ten APIs in code; the eleventh check, `infrastructure`, runs a preflight before the provider is fetched and plans on fake inputs with no network and no credential; nothing is applied before G1, and the policy engine and the resources are PT-10a2 to PT-10a13's*) (*since PT-10a2, ADR-0214, `infra/policy/check-plan.ts` refuses on that plan, by rule id, an unlisted type, a scheduler or trigger, another provider, a module, a provisioner or an unlisted API (P1), an unlisted input, a default or a real fixture value (P12) and a location outside the region (P13); a negative fragment must fail through a real plan in CI; the other rules come with what they guard*) | `tests/container-images.test.ts` |
| Migrations in production | no image or job (*CI refuses a change to a migration the first parent held, and checks the applied checksums after the fresh apply, since PT-8a, ADR-0191; the image is PT-8c's*) (*CI seeds identity, membership and billing rows at migration 35 and fails a later migration that loses or changes them or leaves a different schema, since PT-8b1; the seed sits at the last migration, so no migration has yet run on seeded rows*) (*every table seeded, the generation, media and FX tables included, since PT-8b2*) (*the migration image, its files compared with the commit's by path and hash in its own CI job, since PT-8c, ADR-0192; not deployed, never pushed; run in `production-mode` from PT-8d, as a production job from PT-10*) (*`production-mode` migrates its PostgreSQL with the image, never from the runner, since PT-8d*) (*the forward-fix procedure written in `migration-notes.md` as a target, not in force until PT-10/G1 and G2, and each migration after 35 checked offline for a transaction statement, `CONCURRENTLY` beside another statement and its "Safe with the previous build" line, since PT-8e, ADR-0193*) (*the allow-list exception path built and the procedure's commands for a failed file, its fix through the allow-list and a file with a `COMMIT` rehearsed in CI on a throwaway database, since PT-8f: the row is closed in code; the production job, its first run and the rollout are PT-10's, G1's and G2's*) | |
| Logs | `level`, not Cloud Logging's `severity` (*`severity` by LogSeverity's names, reserved keys dropped, since PT-7a, ADR-0181; now in `logger.ts` `emit()`*) (*message a constant and through `redact`, a URL's user name and password dropped, since PT-7a2, ADR-0182*) (*an uncaught request error a JSON line since PT-7b1, ADR-0185; no raw `console.error` or `console.warn` line from the production web server since PT-7b2, ADR-0186*) (*the ops command `provision-subscription` refuses an address with a user or password in any argument and prints fixed lines for unusable arguments, never a value, at most an unknown option's name shaped `^--[a-z-]+$`, since PT-9a1, ADR-0205; it still prints through `console`, and its run errors are PT-9a2's*) (*a run that throws exits 3 with a fixed line and a code alone, never a message, stack or host, and a refused environment exits 4, since PT-9a2, ADR-0205 Decisions 2 to 4*) | `packages/observability/src/logger.ts:37-42` |
| CI | two runs per commit; `database` and `e2e` on a floating `postgres:16` (*one run per commit, one pinned PostgreSQL since PT-6a, ADR-0179*) | `.github/workflows/ci.yml` |
| Dependencies | no image scanner; `sharp`, `postcss` and `zod` advisories (*`sharp` and `postcss`'s `nanoid` and `source-map-js` fixed since PT-6c; each image scanned with pinned Syft and Grype, failing on a fixable critical finding, since PT-6b, ADR-0180; `zod` 4.6.7 since PT-6d*) | `TODO.md` |
| Worker runtime | exits 2 in production; development pipeline only | `apps/worker` |
| Bounds, moderation, recovery budget | none; a Unit can be held forever | |
| Page policy | no report endpoint, HSTS without subdomains, the prerendered 404's scripts with no nonce, no policy on `/_next/` and `/favicon.ico`, no `upgrade-insecure-requests` (*the 404 rendered per request, its scripts nonced, and the API policy on `/_next/` and `/favicon.ico` from a build, since PT-7c1, ADR-0188; a report endpoint logging only categories since PT-7c2, ADR-0189, which nothing reports to until PT-7c3; both page policies report to it since PT-7c3; `upgrade-insecure-requests` in the production policy and HSTS's grammar pinned since PT-7c4, ADR-0190: PT-7c done in code but PT-7c5, HSTS subdomains, after T2*) | `apps/web/src/lib/security-headers.ts`, `TODO.md` |

## Order

Launch gates (PT-1 to PT-5) wait on the product owner's answers to the
seventeen questions sent on 2026-11-26. Meanwhile the platform milestones
that need no answer and no account go first, starting with PT-6a.
*Amended in PT-9c2: the owner answered the launch gates' Owner calls
1 and 2 on 2026-12-02, all as recommended (ADR-0207): deletion
launches with PT-3c's departures, the trash lifecycle is not a launch
gate, and a `FAILED` photo's original is to be deleted (PT-2d).*

## Deviations from the approved plan

- PT-7c, the page policy (the plan's row PT-7c, "Each is a CTO call
  recorded in an ADR", depending on T0 only): HSTS `includeSubDomains`
  and `preload` bind the product owner's whole domain, so they wait on
  the domain decision (T2) and the product owner, as a new milestone
  PT-7c5, after PT-7c1 to PT-7c4. This changes the approved row's
  dependency and owner, so it is to be told to the product owner, with
  PT-7c5 added to T2's "Unblocks" the next time the owner summary is
  sent. PT-7c is not done until PT-7c5 is done or explicitly dropped,
  even once PT-7c1 to PT-7c4 have merged (recorded in PT-7c1).
  *Amended in PT-7c4: ADR-0190 Decision 5 records this change of the
  row, and Decision 3 the rule PT-7c5 follows, with the question for
  the product owner, mail link tracking under the apex included. The
  product owner was told on 2026-11-26, 13:36Z, in the project
  thread.*
