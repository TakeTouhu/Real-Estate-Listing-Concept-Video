# Gap analysis — production readiness, part 1

Base: `main @ 148b6f6` (PR #173, AT-12; post-merge CI run 976 green).
Plan: `/mnt/project-files/cto/production-readiness-proposal.md`, approved by
the product owner on 2026-11-16 with its defaults. RD-1 was merged on the
product owner's yes. Since the product owner's standing approval of
2026-11-16 08:08Z, a milestone of an approved plan is merged without asking
again, once CI is green on its head and an independent review finds nothing
blocking; the merge commits of RD-2a onward record it. Starting another
plan still needs the product owner's yes, and what this plan leaves BLOCKED
stays BLOCKED until it is explicitly authorized (ADR-0054 Decision 7).

The plan works toward Phase 7's scope (`docs/Roadmap.md`) but is not the
whole phase, so it receives no `phase-N-complete` tag.

## What the plan must reach

A production build, started against local stand-ins for Google Cloud (a
storage emulator, a mail catcher, ClamAV), lets a person sign up, verify
their address, upload photos that are scanned and stored, and invite a
colleague, with every development adapter refused and every sensitive
request rate-limited. Nothing is deployed, no email leaves a machine, and no
paid service, outside account or credential is used. Paid Provider
Activation, production Provider credentials, production paid AI calls,
production scheduler activation and live Stripe charges stay BLOCKED
(ADR-0054 Decision 7).

## What a production build does on the base

| Piece | State on `148b6f6` | Where |
| --- | --- | --- |
| Choosing the web app's adapters | each service picks its own, in four files (*one place since RD-1, ADR-0150*) | `apps/web/src/lib/property.ts`, `mailer.ts`, `storyboard.ts`, `analysis.ts` |
| Object storage | in-memory (ADR-0008) or the development shared folder (ADR-0085), both refused in production; no Google Cloud Storage adapter (*one is written, not yet used, since RD-3a, ADR-0156; the web app uses it since RD-3d, ADR-0159*) (*its first token is asked again on 429 and 503 since PT-13b1, ADR-0235*) | `@app/storage` |
| Malware scanning | `PassthroughMalwareScanner`, which knows only the EICAR test file, refused in production (ADR-0054 Decision 5) (*a ClamAV scanner is written, not yet used, since RD-5a, ADR-0163; the web app uses it when `CLAMAV_HOST` is set since RD-5b, ADR-0164*) | `@app/storage` `scanner.ts` |
| Email | the development outbox (ADR-0126), refused in production; with none, sign-up cannot send its verification link (ADR-0129) (*an SMTP sender is written, not yet used, since RD-6a, ADR-0166; its settings are checked since RD-6c, ADR-0167; the web app uses it when `SMTP_HOST` is set since RD-6d, ADR-0168*) (*each send ends within the owner's 30 seconds since PT-13a1, ADR-0234*) (*a reset's answer still waits for its email, as the owner chose in PT-13c1, ADR-0236*) | `apps/web/src/lib/mailer.ts` |
| Rate limiting | none, beyond locking an MFA sign-in after five wrong codes (*sign-in and wrong MFA codes are limited since RD-7d, ADR-0171, and the reset and verification emails since RD-7e, ADR-0172, in PostgreSQL: ADR-0169, ADR-0170; sign-up per client address, and invitations, uploads, analysis, video starts, downloads and Unit purchase approvals per account, since RD-8, ADR-0173*) (*replacing recovery codes per account since PT-12b1, ADR-0233*) (*composing a storyboard per account since PT-12b1b, ADR-0233*) (*cancelling an invitation per account since PT-12b2, ADR-0233*) | |
| Start-up checks | the environment schema refuses the development folders in production; an adapter refuses only when first built; `MFA_SECRET_KEY` is optional (*a production start is checked since RD-2a, ADR-0151*) (*the worker's own schema and start check are written, not yet called, since PT-14a1, ADR-0237*) (*the worker's start file runs that check, in place of the Phase 0 self-check, since PT-14a2*) | `@app/shared` `env.ts` |
| Readiness | a provider self-check and whether the MFA key is set; not the database or storage (*both are asked since RD-2b, ADR-0152, and the database within a limit since RD-2c, ADR-0153; what the start check refuses is given since RD-2d, ADR-0154; the web app's own database client is asked to connect since RD-2e, ADR-0155*) | `apps/web/src/lib/health.ts` |
| Same-origin check | on 20 of the 45 route files with a mutating handler; sign-in, sign-up, password reset, email verification, MFA, organization creation, uploads, analysis review, storyboard and video projects rely on `SameSite=Lax` alone (the entry in `docs/decisions/TODO.md` still names two routes) (*every cookie-based change but the token-authorized upload `PUT` since RD-9c, ADR-0174; the signed-in work routes since RD-9b*) | `apps/web/src/lib/same-origin.ts` |
| Security headers | none app-wide; the download route sets its own `Content-Security-Policy` and `nosniff` (*app-wide headers and an API policy since RD-9d and a page Content Security Policy with a nonce since RD-9e, ADR-0174; the download route keeps its own*) | `apps/web/src/app/api/storage/download/route.ts` |
| Container images | none; `infra/` holds a README only (*the web app's image is built and run in CI, pushed nowhere, since RD-10a, ADR-0175; the worker's runtime layer, with Debian 13's FFmpeg, since RD-10c, ADR-0176*) | `apps/web/Dockerfile`, `apps/worker/Dockerfile` |
| Image analysis, prompt moderation | the offline adapters (ADR-0009, ADR-0014); not refused in production, and not replaced by this plan | `@app/ai-providers`, `@app/domain` |
| Content moderation (ADR-0052 Decision 15) | **none**: no check for the prohibited-content categories, of prompts or photos (*since PT-20a, ADR-0249: the check's port, its verdict rules and a test check, refused in production, are written; nothing calls them yet*) | |

## The milestones

Eleven pull requests. Each is split further where it would exceed about 500
changed lines.

| PR | What | Migration |
| --- | --- | --- |
| RD-1 | The web app's adapters chosen in one place (ADR-0150) | none |
| RD-2 | Boot-time check of adapters and secrets (*RD-2a, ADR-0151*); readiness checks the database and storage (*RD-2b, ADR-0152*); how those checks are limited (*RD-2c, ADR-0153*); a start RD-2a could not check (*RD-2d, ADR-0154*); an address the web app's own database client cannot read (*RD-2e, ADR-0155*) | none |
| RD-3 | Google Cloud Storage adapter for the web storage port, tested on an emulator (*its objects over the JSON API, and the emulator in CI: RD-3a, ADR-0156; its streamed read: RD-3b, ADR-0157; its credential and its own connections: RD-3c, ADR-0158; in the web app: RD-3d, ADR-0159*) | none |
| RD-4 | Google Cloud Storage for the worker's copy and deliverable writes (*the worker's reads and first-wins writes: RD-4a, ADR-0160; the staging sink's upload: RD-4b, ADR-0161; the development pipeline beside the emulator: RD-4c, ADR-0162*) | none |
| RD-5 | ClamAV scanner, with ClamAV in CI (*the scanner, ClamAV in CI and the upload going on only on a clean verdict: RD-5a, ADR-0163; in the web app: RD-5b, ADR-0164; the upload panel's Retry: RD-5c, ADR-0165*) | none |
| RD-6 | SMTP email adapter, tested with a mail catcher (*the sender: RD-6a, ADR-0166; proved against Mailpit in CI: RD-6b; its settings: RD-6c, ADR-0167; in the web app: RD-6d, ADR-0168*) | none |
| RD-7 | Rate limiter in PostgreSQL; sign-in, reset, verification resend, MFA (*the rule: RD-7a, ADR-0169; the counters table: RD-7b; settings, client address and subjects: RD-7c, ADR-0170; sign-in and MFA codes: RD-7d, ADR-0171; reset and verification emails: RD-7e, ADR-0172*) | 1 |
| RD-8 | Rate limits on invitations, uploads, analysis, generation start, downloads, Unit purchase (*sign-up per client address: RD-8a, ADR-0173; the signed-in limiter client, the JSON answer and uploads: RD-8b; invitations: RD-8c; analysis: RD-8d; downloads: RD-8e; generation start: RD-8f; Unit purchase: RD-8g*) | none |
| RD-9 | Same-origin on every cookie-based change; security headers (*the rule and the refusal log: RD-9a, ADR-0174; the signed-in work routes: RD-9b; sign-in, sign-up, MFA and the account links: RD-9c; fixed headers and the API policy: RD-9d; the page Content Security Policy: RD-9e*) | none |
| RD-10 | Container images for the web app and the worker, built in CI (*the common rules, the web image and its CI job: RD-10a, ADR-0175; the worker image and its CI job: RD-10c, ADR-0176*) | none |
| RD-11 | A production-mode test against the emulators; completion report (*the production image against stand-ins: RD-11a, ADR-0178; the browser through the front: RD-11b; `docs/production-readiness-completion.md`: RD-11c*) | none |

The worker has no production runtime on the base: its start file runs a
provider self-check and exits, and every runner is assembled only in the
development pipeline, which refuses production (ADR-0106 to ADR-0108). Its
production assembly belongs to part 2, with that runtime. RD-4 makes its
storage seam work on Google Cloud Storage for part 2 to use.
*Amended in PT-14a2: the start file no longer runs a provider
self-check; it runs the worker's start check (ADR-0237), which refuses
every production start until a route exists.*
*Amended in PT-14b1: the worker's production store, Google's alone
where both `NODE_ENV` values say production, is written, not yet
called (ADR-0238).*
*Amended in PT-14a3: the production worker's assembly of the eight
provider-neutral steps is written, not yet called (ADR-0239).*
*Amended in PT-14b2: the reconciliation policy and the pass size are
settings a production start requires, with no default (ADR-0241).*
*Amended in PT-14b3: the lease and retry delay of media validation,
composition and the final validation are settings a production start
requires, with no default (ADR-0242).*
*Amended in PT-16a: the table that is to keep the defects of the
composition plan, composition and the final validation, insert-once
and kept, is written; nothing records a defect yet (ADR-0243,
migration 39).*
*Amended in PT-16b: the composition plan, composition and the final
validation record the defects they catch in that table, and the
production assembly requires the recorder; nothing reads a record yet
(ADR-0244).*
*Amended in PT-15a: the one-pass command runs each of the eight steps
once on the production assembly and ends with one line and exit code
0 or 3; no start reaches it until a route exists (ADR-0245).*
*Amended in PT-15b1: the worker's code is bundled and checked in a
build stage of its own; the image is unchanged and takes it in
PT-15b2 (ADR-0246).*
*Amended in PT-15b2: the worker image runs the bundle as its
entrypoint, and CI runs it offline to the start check's refusal
(ADR-0247).*
*Amended in PT-16c: an operator command lists the recorded defects,
auditing each organization listed before anything is shown, against
development and CI databases only until it has a role of its own
(ADR-0248).*

## Defaults the product owner approved

1. Signed links stay the app's own; every byte passes through the app.
2. Rate limits start at documented, configurable values: sign-in 5 failures
   per 15 minutes per account and per IP, then a growing cooldown; reset and
   verification emails 3 per hour per address.
3. A production build refuses to start without `MFA_SECRET_KEY`.
4. ClamAV, self-hosted.
5. SMTP, so the email adapter is ready for whichever service is chosen.

## Decisions outside this plan

Listed in the proposal for the product owner, and not needed by any
milestone here: the email service and sending domain; the Google Cloud
project and region; a content-moderation vendor for ADR-0052 Decision 15;
the primary provider route. `docs/decisions/TODO.md` tracks each.
