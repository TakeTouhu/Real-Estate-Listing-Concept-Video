# Open decisions and unresolved items

Per `CLAUDE.md`: do not invent missing business rules — record them here.

## WaveSpeedAI

- [x] Verify the current WaveSpeedAI public API contract (submit path, result
      path, response envelope, status vocabulary, polling guidance). Done
      2026-07-27 — matches `docs/WaveSpeedAIIntegration.md`; see ADR-0005.
      `docs/WaveSpeedAIIntegration.md` left unchanged.
- [ ] Confirm the webhook authentication/signature mechanism WaveSpeedAI
      currently supports (for `POST /internal/webhooks/wavespeed`). The docs
      page was not machine-fetchable during Phase 0 verification.
- [ ] Confirm whether WaveSpeedAI supports cancellation, and the endpoint.
- [ ] Obtain real model capabilities, supported durations/resolutions/aspect
      ratios, concurrency limits, and **pricing** (placeholder pricing to be
      wired when `WaveSpeedVideoProvider` is implemented in Phase 1).
- [ ] Review WaveSpeedAI commercial-use terms, data handling, retention, and
      model policy before production launch.
- [ ] **Provider-agnostic submission certainty is required before any paid
      submission.** 4C-3B-1 shipped diagnostic sanitization only (ADR-0031).
      The remaining work is a **common contract plus per-adapter evidence**, and
      the split matters — the original 4C-3B-2 design was written when WaveSpeed
      was the only provider, and it put a universal HTTP-status rule in the
      shared layer. That is no longer sound: since ADR-0033 the architecture is
      multi-provider, and a queue-based provider need not express certainty
      through HTTP status at all.

      **There is no ADR-0032 file, and none should be written.** The number
      appears in earlier prose as a placeholder for a decision that was planned
      but never recorded as an ADR — the earlier WaveSpeed-centric design exists
      only as superseded planning and as branch history on
      `claude/real-estate-virtual-tour-phase-4c3b2-hga252`. That branch is
      **read-only reference material**: it is not merged, rebased or
      cherry-picked wholesale, and any idea taken from it must be revalidated
      against the contract below before it counts as a decision. **This entry is
      the active specification.**

      **Common, provider-agnostic:**

      ```text
      ProviderSubmissionOutcome
        ACCEPTED
        DEFINITIVELY_REJECTED
        SUBMISSION_UNKNOWN
      ```

      The common contract carries **no universal HTTP-status allowlist**. Each
      adapter owns the evidence mapping its own provider's response and
      transport behaviour into these three outcomes, because only the adapter
      knows what its provider's responses mean.

      Invariants the common contract must preserve, whichever adapter is in play:

      - exactly one paid submission attempt;
      - no blind automatic POST retry;
      - an ambiguous submission is **never** represented as an ordinary
        retryable rejection;
      - retryability and submission certainty are separate concepts — a thing
        can be safe to retry, unsafe to retry, or unknown, and "unknown" is not
        a kind of "retryable";
      - transport and provider-response interpretation stays **inside** each
        adapter, never in the shared layer.

      **WaveSpeed adapter (approved, subject to re-verification when that work
      is rebuilt):**

      ```text
      400 -> DEFINITIVELY_REJECTED
      401 -> DEFINITIVELY_REJECTED
      403 -> DEFINITIVELY_REJECTED
      everything else after invocation -> SUBMISSION_UNKNOWN
      ```

      **The common contract and the WaveSpeed adapter are done** — Phase
      4C-3B-2C-1, ADR-0035. `createGeneration` returns
      `ProviderSubmissionOutcome`; the union carries no `retryable` and no HTTP
      status, both pinned at compile time; WaveSpeed allowlists 400/401/403
      through a closed switch with no exported backing array; 422 is **not**
      carried forward as definitive; malformed-2xx semantics, manual redirect
      handling, the 60 s submission timeout, exactly-one-POST evidence and
      fake-provider submission outcomes all landed.

      **The fal adapter is done too** — Phase 4C-3B-2C-2, ADR-0035 §7. Its
      classifier was established from fal's own published queue contract rather
      than inferred from WaveSpeed's, and the two deliberately differ: fal
      treats no remote status as definitive. Provider-neutrality is therefore
      demonstrated rather than claimed. The adapter is dormant and
      production-unreachable.

      Still unverified against the live fal API: endpoint, field names, native
      token and the `request_id` envelope all come from documentation, and must
      be re-verified before fal is enabled.

      **Persistence and reconciliation are still required before any provider
      charge is possible.**
- [ ] **`SUBMISSION_UNKNOWN` is representable but not survivable.** ADR-0035
      makes the ambiguous outcome expressible and stops it being silently
      re-POSTed; nothing yet persists it, reconciles it against the provider, or
      holds a credit reservation open while it is unresolved. Today the
      guarantee is that the system cannot silently re-charge — not that it can
      recover. `DEFINITIVELY_REJECTED` may fail an attempt and release its
      reservation; `SUBMISSION_UNKNOWN` must not, because a reservation released
      against work the provider is billing produces an unfunded charge. Required
      alongside submission audit persistence and the paid gate.
- [x] **Phase 4C-3B-2B — the resolution migration.** Done (ADR-0034). Request
      identity is versioned (`sha256:v2:`) over a twelve-element tuple carrying
      both resolutions plus the frozen delivery plan and the model key;
      `SceneGeneration` gained five all-or-none V2 snapshot columns that are
      never backfilled; `VideoProject.targetOutputResolution` is constrained to
      the product vocabulary at the API, UI, service and database boundaries,
      with the migration failing closed rather than rewriting a legacy value;
      `generationRequestFactsFrom` refuses a V1 row, a partial snapshot, a row
      carrying both vocabularies, and a snapshot disagreeing with its own hash
      version; `startScene` takes an optional `modelKey` with no fallback;
      preflight resolves the catalog by the attempt's own frozen key and refuses
      `MODEL_UNAVAILABLE` before signing; and the provider boundary carries
      `nativeGenerationResolution`. Follow-ups it did **not** do are listed
      below.
- [ ] **Nothing normalizes a delivered video to its target yet.** ADR-0034
      records `UPSCALE` / `DOWNSCALE` and performs neither, so an H3 Max 1080p
      deliverable would be a 768P generation at 768P. Phase 5 owns composition,
      and until it lands the product must not describe any `nativeMeetsTarget:
      false` output as native — the flag is persisted and audited so that claim
      is checkable, not so it can be ignored.
- [ ] **No customer-facing surface exposes `nativeMeetsTarget`.** It is on the
      row and in the audit log, but nothing shows a customer that the 1080p they
      asked for will be upscaled on the model they picked. Deciding where that
      disclosure belongs is a product question, and it is a prerequisite for
      offering model selection in the UI (there is no model selector yet — the
      argument exists on the service and has no HTTP or UI caller).
- [ ] **A catalog delivery-plan correction silently strands admitted rows.**
      Preflight now refuses them (`MODEL_DELIVERY_PLAN_CHANGED`, terminal), which
      is the safe outcome — but nothing tells an operator *before* they edit the
      catalog how many admitted attempts the edit would strand, and nothing
      reports them afterwards. A read-only reconciliation query over
      `scene_generations` against the current catalog is worth having before
      paid execution, and is a prerequisite for any routine catalog correction.
- [ ] **Verify MiniMax H3 and Veo 3.1 before either can be selected.** Both are
      in the catalog as `UNVERIFIED` with their missing items listed. H3 in
      particular is the model the product would want when native 1080p detail
      matters, and its documented native output ("2K") has no single reading in
      lines.
- [ ] **The paid gate may not be enabled until the WaveSpeedAI pricing contract
      is resolution-aware and verified.** Official pricing (2026-08-29) is
      resolution-dependent — 480p $0.02/s, 720p $0.04/s, 1080p $0.06/s, billed to
      a maximum of 20 seconds. The current `costPerSecondMinor` placeholder is
      one-dimensional and cannot represent it, so every reserved credit amount
      derived from `estimateCost` is wrong for 480p and 1080p. No `verified`
      boolean was added: a flag does not make the contract correct.
      **Required before gate enablement.**
- [x] Implement `WaveSpeedVideoProvider` submission/status/cancel/estimate +
      error normalization behind the adapter boundary (Phase 1, injected HTTP
      client, offline tests). Webhook handler + polling worker remain Phase 4.

## Phase 1 follow-ups

- [ ] Reconcile the `Credential` table (added in ADR-0006 for email/password
      auth) with `docs/DataModel.md`, or update the data model.
- [ ] Add a live-PostgreSQL CI job (`services: postgres` + `prisma migrate
      deploy`) running the Prisma-adapter integration tests. Tenant-isolation
      and audit behaviour are currently proven with in-memory adapters.
- [ ] Add OAuth (Entra ID / Google) and optional MFA for privileged roles.
      *ADR-0052 Decision 18 superseded the MFA half: authenticator-app MFA is
      mandatory for privileged users. MFA-1 built its foundation, MFA-2
      its screens and two-step sign-in, MFA-3 made it mandatory, and MFA-4
      added an organization's requirement for all members (ADR-0065). Entra ID
      and Google SSO stay post-release.*

## Phase 2 follow-ups

- [x] Guard against accidentally shipping the non-production adapters: both
      `LocalObjectStorage` and `PassthroughMalwareScanner` now throw
      `NonProductionAdapterError` when constructed under `NODE_ENV=production`.
      The message names the adapter and required action and contains no secrets;
      development/test are unaffected. Covered by
      `packages/storage/src/production-guard.test.ts`. **This mitigates the risk
      of an accidental production deployment but does not remove the underlying
      work below.**
- [ ] Replace `LocalObjectStorage` (in-process, not durable or multi-instance
      safe) with a real adapter behind the same `ObjectStorage` port before
      production launch (ADR-0008). Still required — the guard blocks production
      use, it does not provide durable storage.
      *GS-3 (ADR-0085) adds a shared folder for development and CI, refused in
      production; it is not a step towards this adapter.*
      **Target settled (ADR-0054 Decision 1): a Google Cloud Storage adapter**,
      not S3 or Azure. The port is unchanged and the domain must not depend on
      Google Cloud SDK types. Note the carried-over work: Phase 5B solved
      absence-versus-permission semantics for S3 (`NoSuchKey` vs `AccessDenied`,
      and the `s3:ListBucket` prerequisite); the equivalent must be established
      against GCS's own error model before the composition probe can be trusted
      in production.
      *RD-3a (ADR-0156 Decision 2), for the web app's port: an object read
      answers the same `404` for a missing object and a missing bucket, so
      absence is counted only from a list in the bucket, and
      `storage.objects.list` on the bucket is the prerequisite, as
      `s3:ListBucket` is. What Google answers without that permission is
      not measured: the emulator has no permissions. The worker's seams are
      RD-4's.*
      *RD-3d (ADR-0159): the web app keeps its objects in Google Cloud
      Storage in production, built only where both `NODE_ENV` values say
      production. The worker's copies and deliverables are RD-4's, and this
      item closes with them.*
      *Amended in RD-4a (ADR-0160): the adapter gives the worker's reads and
      first-wins writes, a key called absent only once a list shows its
      bucket is there, as for the web app; the worker is not given them
      yet. RD-4b adds the staging sink's upload and RD-4c the development
      pipeline beside the emulator. The item closes at part 2, when the
      worker is first given its view in production.*
      *Amended in RD-4b (ADR-0161): the adapter gives the staging sink's
      upload too, one resumable upload per scene, published by its last
      chunk only where nothing is stored; the worker is not given it yet.
      RD-4c gives the development pipeline the view beside the emulator.
      The item still closes at part 2.*
      *Amended in RD-4c (ADR-0162): the development pipeline builds the
      worker's view on the emulator; nothing builds it in production. The
      item still closes at part 2.*
- [x] Replace `PassthroughMalwareScanner` with a real scanning engine (ClamAV or
      an approved vendor) behind the `MalwareScanner` port. Still required — the
      guard blocks production use, it does not provide real scanning.
      **Decision recorded (ADR-0054 Decision 5): production malware scanning is
      mandatory and `PassthroughMalwareScanner` is not permitted in production.**
      Uploads stay quarantined until validation and scanning succeed, and failed
      or unscanned prohibited input is never sent to the AI Provider.
      *Amended in RD-5a (ADR-0163): the ClamAV scanner is written and runs
      in CI against a pinned ClamAV, and an upload goes on only on a clean
      verdict; nothing builds the scanner yet. RD-5b gives it to the web
      app, the only caller; what a deployment needs is under "Open in
      RD-5a".*
      *Amended in RD-5b (ADR-0164): done. The web app scans with ClamAV
      when `CLAMAV_HOST` names a daemon, and a production start allows
      ClamAV alone for malware scanning, so the test scanner cannot serve
      production. Setting up clamd for the deployment stays open under
      "Open in RD-5a".*
- [ ] Extend the production-safety guard to boot-time validation of the whole
      adapter set, so a misconfigured production deployment fails before serving
      any traffic rather than on first use (Phase 7 hardening). *Done for the
      web app in RD-2a (ADR-0151): a production start is ended when a port's
      adapter is not one production may use. The worker has no production
      runtime yet; its start is checked with it, in part 2 of the production
      readiness plan.*
- [ ] Move image processing off the upload-completion request path into the
      async worker once the queue lands in Phase 4.
- [ ] **Publish the `phase-*-complete` annotated tags to the remote.** Still
      blocked as of 2026-07-28: `phase-0-complete`, `phase-1-complete`,
      `phase-2-complete`, `phase-3a1-complete`, and `phase-3a2a-complete` exist
      only in the local clone and
      `git ls-remote --tags origin` is empty. Tag-ref pushes fail with
      `HTTP 403` (retried with explicit refspecs, `--tags`, and a single tag);
      branch pushes to the same remote succeed, so the proxy rejects tag refs
      specifically, and the GitHub tooling has no create-ref API. Needs a
      maintainer push:
      `git push origin refs/tags/phase-0-complete refs/tags/phase-1-complete refs/tags/phase-2-complete refs/tags/phase-3a1-complete refs/tags/phase-3a2a-complete`
- [x] **Decide the near-duplicate UX (block vs warn).** **Settled by ADR-0052
      Decision 14: neither.** No customer-facing near-duplicate warning, no
      generation block, no Unit consequence. Visual similarity between photos is
      intentionally the customer's responsibility. Perceptual-hash and
      `duplicateOf` data may remain for internal engineering/quality analysis
      only, and no new near-duplicate UX may be added.
- [x] **Remove the shipped near-duplicate UX that now contradicts ADR-0052
      Decision 14.** *Done by ADR-0063 (2026-10-15, migration 24):* no clusters,
      no primary choice, no "looks similar" line, no one-approved-per-group
      index, and storyboards admit approved look-alikes. The original item, kept
      as evidence: the Phase 3B-3a/3b analysis-review surface clustered
      near-duplicates and permitted only one member of a group to be approved,
      and the request carried a `primaryAssetId`. The Phase 3B records stay as
      historical evidence of what shipped.
- [ ] **Confirm the near-duplicate removal's choices ADR-0052 does not make**
      (ADR-0063):
      1. `duplicateGroup` and `duplicateOf` leave the API responses, not only
         the screens;
      2. an approve request's `primaryAssetId` is ignored rather than refused;
      3. photos rejected under the old rule are not restored automatically.
- [ ] Consider a DCT-based pHash if aHash proves too permissive on real photos.
- [ ] Extend the live-PostgreSQL integration suite (added in Phase 3A-2a) to the
      identity and property repositories; it currently covers the analysis
      repository only.
- [ ] **Make analysis persistence and audit persistence atomic.** Since Phase
      3A-2b the analysis row is written before its audit event, so an audit-sink
      failure returns an error while the analysis row remains `SUCCEEDED`. That
      boundary is deliberate — the alternative loses a completed analysis when
      only its audit write failed — but it means the two writes are not atomic.
      Closing the gap requires either a shared database transaction spanning the
      analysis row and the audit row, or a transactional outbox (append the audit
      event to an outbox table inside the same transaction as the analysis row,
      then publish it asynchronously with at-least-once delivery and dedupe on
      the event id). The outbox generalizes to credit settlement and provider
      webhooks in Phases 4–6, so decide it once, at the persistence layer, rather
      than per service.
- [x] **Add rate limiting as one cross-cutting milestone.** `CLAUDE.md` requires
      rate-limiting login, uploads, generation and billing; none of them is
      limited today. **Shape settled (ADR-0054 Decision 5):** defense in depth
      across account / organization / IP / endpoint, covering login, password
      reset, MFA recovery, uploads, generation, downloads and billing (*and,
      since AT-3a, ADR-0128, asking for a verification email again: each ask
      sends mail, so unlimited asks could fill a mailbox*) (*since AT-3b,
      ADR-0129, that ask is a route: `POST /api/auth/verify-email/resend`, for
      a signed-in account whose address is not verified*) (*since AT-4b-1,
      ADR-0131, asking for a password reset link also sends mail, to any
      address with an account, and takes longer for one: limiting it also
      blunts telling addresses with accounts from the rest by timing*)
      (*since AT-4c, ADR-0133, that ask is a route anyone can post to:
      `POST /api/auth/reset-password/request`; its limit must be in place
      before production gets an email service*) (*amended in RD-6d,
      ADR-0168: a production start may now choose SMTP; part 1 deploys
      nothing, and no deployment is to set `SMTP_HOST` before RD-7 and RD-8
      put the reset and invitation limits in place, which nothing in code
      enforces*) (*since AT-6b, ADR-0136,
      inviting sends mail to any address an `OWNER` or `ADMIN` enters, from
      `POST /api/organizations/{id}/invitations`; each pending invitation
      takes a seat, but cancelling and inviting again sends again, so its
      limit too must be in place before production gets an email service*);
      progressive cooldown on login failure; a rate-limited request must not
      consume a Unit or cause a Provider POST; plan generation concurrency is a
      **separate** control from abuse limiting. The working value *5 failures /
      15 minutes* is a configurable starting point, **not** a commercial
      contract, and the production constants still need measured evidence. and Phase 3A-3 deliberately did not add it for the analysis
      endpoints alone, because protecting one of four surfaces reads as
      protection without being it. Needs a shared limiter (per organization and
      per IP, with a store that survives multiple instances) applied to
      `/api/auth/*`, the upload routes, the analysis `POST` routes, and
      generation when it lands in Phase 4.
      Since UP-3 (ADR-0068 Decision 5) the Unit purchase route
      (`POST /api/organizations/{id}/unit-purchases`) is the first billing
      route, and it is not limited either. Since GS-10c (ADR-0111 Decision 5)
      the start route (`POST /api/video-projects/{id}/generations`, built only
      in development with the test provider) is the first generation route;
      it must be limited, and its form's size bounded, before any production
      route serves a start.
      *Amended in RD-7d (ADR-0171): sign-in is limited per typed address and
      per client address, and wrong MFA codes per account, in PostgreSQL
      (ADR-0169, ADR-0170); the values are settings with documented
      defaults. Uploads, analysis, generation, downloads, invitations and
      Unit purchase wait for RD-8.*
      *Amended in RD-7e (ADR-0172): reset links and verification emails are
      limited per address, and reset requests per client address. Still
      open until RD-8.*
      (*amended in RD-7e, ADR-0172, of the RD-6d amendment above: the reset
      and verification limits are in place; the invitation limit waits for
      RD-8, so the rule that no deployment sets `SMTP_HOST` stands*)
      *Amended in RD-8c (ADR-0173): the invitation limit is in place, so
      the condition this rule named is met; the email service and its
      sending domain stay the product owner's.*
      *Amended in RD-8f (ADR-0173): the start is counted per account
      before any Unit is reserved; its form's size is still not bounded.*
      *Done in RD-8g (ADR-0169 to ADR-0173): sign-in, MFA codes, the
      emails, sign-up, invitations, uploads, analysis, generation start,
      downloads and Unit purchase are limited. What remains is under
      'Open in RD-8'.*
- [x] **Extend the same-origin check to every cookie-based mutation route.**
      `SecurityCompliance.md` asks for CSRF protection where cookie-based
      mutations are used. The session cookie is `SameSite=Lax` (ADR-0006),
      which keeps it off a form posted from another site but not from another
      origin of the same site. UP-3 checks `Origin` on the Unit purchase route
      (`isSameOriginPost`, ADR-0068 Decisions 4 and 5) and GS-10c on the start
      route (ADR-0111 Decision 1); every other form and JSON mutation route
      relies on `SameSite=Lax` alone. Applying the check
      across them is one cross-cutting milestone, like rate limiting, and needs
      the deployment's proxy to pass the addressed host. *Later milestones
      added it to more routes: on `main @ 148b6f6`, 20 of the 45 route files
      with a mutating handler check it
      (`docs/production-readiness-gap-analysis.md`). RD-9 is planned to close
      this entry.*
      *Amended in RD-9a (ADR-0174): the check compares `Origin` with
      `APP_BASE_URL`'s origin where it is set, and refuses in production
      where it is not; a test of every route file names the routes still
      unchecked.*
      *Amended in RD-9b (ADR-0174): the signed-in work routes are checked;
      MFA, sign-in, sign-up, sign-out, organization creation and the
      account links remain.*
      *Done in RD-9c (ADR-0174): every cookie-based change under
      `apps/web/src/app/api` checks its origin first, and a test of every
      route file keeps it so; `PUT /api/storage/upload`, authorized by its
      token alone, is the one exception. What remains is under 'Open in
      RD-9'.*
- [ ] **Decide whether analysis should run in the request or on the queue.**
      Phase 3A-3 runs it synchronously, which is fine for the offline
      deterministic adapter but not for a real vision vendor. Settle this before
      any vendor integration; it pairs with the Phase 4 job queue.
- [ ] Deduplicate concurrent analysis work. Since Phase 3A-2b the unique index
      on `asset_analyses.assetId` guarantees a single row and convergent
      results, but two concurrent requests for the same asset each perform their
      own provider call. A lease or conditional status update (`PENDING` claimed
      by exactly one worker) belongs with the job queue in Phase 4.

## Phase 3B follow-ups

- [ ] **Expose a machine-readable refusal reason on review errors.** Every
      domain refusal from `approve` / `reject` — duplicate conflict, already
      reviewed, blocking finding, missing primary, blank reason — is
      `VALIDATION_FAILED` / `422` today, so the only thing distinguishing them is
      the human-readable `error.message`. The review UI therefore renders that
      message as-is and never parses it (Phase 3B-3b), because matching on the
      text would turn a display string into an implicit API contract. Adding a
      stable `reason` code to the error envelope is the prerequisite for
      case-specific reviewer messaging, a `409` for duplicate conflicts, or any
      UI behaviour that branches on *which* rule refused.
- [ ] **`loading.tsx` changes the unauthenticated redirect shape.** With a
      loading boundary on `/properties/{id}/review`, Next flushes the shell
      before `redirect("/login")` resolves, so an unauthenticated request gets
      `200` plus a client-side redirect instead of `307`. No data is exposed —
      the body is only the skeleton — but the redirect is a visible extra step.
      Fixing it means dropping the loading state or moving the auth check into
      middleware.
- [ ] **Integration-test guard inconsistency.** Only
      `review-duplicate-conflict.db.test.ts` skips cleanly when `DATABASE_URL`
      is unset; `analysis-repository.db.test.ts` and `review-transaction.db.test.ts`
      still fail inside `beforeAll` (they merely *report* their tests as
      skipped). The same four-line guard fixes both. CI always sets
      `DATABASE_URL`, so this only affects local runs.

## Phase 3C follow-ups

- [ ] **Align the older repository update contracts, or accept the divergence.**
      `VideoProjectRepository.update(organizationId, id, changes)` takes only
      genuinely mutable fields, so `propertyId`, `organizationId`, `createdAt`
      and `updatedAt` cannot be supplied at all — an attempted property move is a
      type error rather than a silently ignored field. The older ports
      (`AssetAnalysisRepository`, `PropertyRepository`, `MediaAssetRepository`,
      `InvitationRepository`) still take a whole entity and rely on their
      adapters enumerating the mutable columns. The divergence is deliberate and
      currently harmless — the new port has no other callers — but the two styles
      should not coexist indefinitely. Converging them is a cross-repository
      refactor and needs its own approval.
- [ ] **`StoryboardScene` generation status vocabulary.** `docs/DataModel.md`
      lists a `status` column but documents no values, and every plausible one
      (`GENERATING`, `READY`, `FAILED`) describes Phase 4 generation. The column
      is deliberately omitted until Phase 4 defines it.

## Phase 3C-3 follow-ups

- [ ] **Replace the offline prompt moderator with a real moderation vendor.**
      `createOfflinePromptModerator` is a deterministic explicit-violation
      detector over the documented product rules, not semantic moderation:
      paraphrase passes it, and a test records that. A vendor adapter behind the
      same `PromptModerator` port, normalizing into the existing
      `ModerationCode` vocabulary, is the fix. Until then, prompt integrity rests
      on structural separation (ADR-0014), not on this matcher. *This entry is
      about the integrity rules only; ADR-0052 Decision 15's prohibited-content
      categories are a separate check, under "Open in RD-1".*
- [ ] **Unstated moderation rules.** Profanity, competitor names, and
      advertising-law constraints are not in any product document, so the offline
      moderator enforces none of them. If they are required, they need stating
      before implementation — the matcher must not grow a general blacklist by
      accretion.
- [ ] **Phase 4 must not flatten `CompiledPrompt`.** The five parts stay
      separate precisely so untrusted text cannot displace a preservation rule.
      Rendering to a provider payload has to preserve that; no code enforces it
      yet because no renderer exists.

## Phase 3C-5 follow-ups

- [ ] **Phase 4 must validate generation against real provider capability
      before any provider call.** `createProject` accepts `durationSeconds`,
      `aspectRatio` and `resolution` with structural validation only, and the
      compose endpoint will accept caller-supplied per-scene duration bounds for
      the same reason: no capability source exists in Phase 3C, and inventing a
      provisional table would bake in limits nothing has verified. **These values
      are not authoritative provider capabilities.** Phase 4 owns checking a
      requested duration, ratio and resolution against the configured model
      before spending a provider call.

## Phase 3C-6 follow-ups

- [ ] **Rename, edit settings, and delete a video project — required for
      commercial-launch readiness, deferred from Phase 3C-6a.** These are
      *deferred, not judged unnecessary*. Today a customer who mistypes a target
      length, aspect ratio, resolution, or prompt has no way to correct it: the
      only remedy is creating another project and abandoning the first, which
      also leaves unusable projects accumulating on the property. Closing this
      needs a `PATCH` and a delete endpoint, the matching `StoryboardService`
      methods with `property:write` authorization and tenant scoping, audit
      events, and a rule for what happens to an already-composed storyboard when
      its settings change (almost certainly: invalidate the fingerprint so the
      storyboard reads stale). **Review before commercial launch.**
- [ ] **Composition duration bounds have no product-level source.**
      `minSceneSeconds` and `maxSceneSeconds` will be explicit required inputs in
      the Phase 3C-6b compose UI, with no default, because no provider-derived
      value exists yet and a prefilled number would function as a provisional
      capability assumption however it were labelled. Phase 4 must replace or
      constrain this input from the configured provider's real capabilities
      before generation.

## Phase 4A-1 follow-ups

- [ ] **An ambiguous provider submission needs an operator reconciliation path.**
      `SUBMISSION_UNKNOWN` has no automatic exit and still holds the local
      generation identity (ADR-0016), so one dropped connection during
      submission blocks that scene from being generated again until a human
      intervenes. That is the correct trade — a stalled scene beats a duplicate
      charge — but it is not free, and nothing resolves it today. Closing this
      needs a way to establish what the provider actually did (querying it for
      the prediction, or explicit operator judgement), an explicit
      operator-driven transition that is **not** a re-POST, and an audit event
      recording who decided what. Deliberately not implemented in Phase 4A-1: it
      is a real operational feature, not a state-machine edge, and inventing an
      automatic version of it would defeat the protection. **Revisit once Phase
      4C shows how often ambiguity actually occurs.**

## Phase 4A-2a follow-ups

- [ ] **Define retention/archive behaviour for scene-generation history before
      any physical deletion path ships.** `scene_generations.videoProjectId` uses
      `ON DELETE RESTRICT`, deliberately unlike every other child in this schema,
      because a generation row can record a paid provider attempt and must not be
      erased by a cascade nobody reasoned about. Today this changes nothing:
      property removal is a **soft** delete and no code physically deletes a
      property or a video project. But the moment a real deletion path is built —
      the Phase 7 retention job, a project-delete endpoint, a tenant offboarding
      flow — it will hit that `RESTRICT` and **must not** be "fixed" by switching
      to `CASCADE`. The product has to decide first: how long paid-attempt
      history is kept, whether it is archived or summarized before deletion, and
      what a billing dispute needs to be able to reconstruct. That is a
      product/finance decision, not a schema tweak. **Revisit before Phase 7, and
      before any project-deletion feature.**

## Phase 4C-3A-1 follow-ups

- [ ] **A physical deletion worker must not remove a source object a provider may
      still depend on.** None exists today: `ObjectStorage.deleteObject` has zero
      production callers, nothing writes `status = DELETED`, and
      `retentionExpiresAt` is only ever set to null — so `DELETION_PENDING` is a
      marker with no storage effect, and Phase 4C-3's "a deletion requested after
      a successful claim does not revoke the licence" is safe as things stand.
      When such a worker is built it must protect assets referenced by a
      generation in **`SUBMITTING`, `PROCESSING` or `SUBMISSION_UNKNOWN`**. The
      third is the one that is easy to miss and most expensive to get wrong:
      `SUBMISSION_UNKNOWN` may represent a request the provider accepted and
      billed even though acceptance cannot be proven locally, so deleting its
      source destroys the recovery path. `MediaAsset` has no relation to
      `SceneGeneration` — `assetId` is deliberately un-foreign-keyed — so the
      worker must check generation state explicitly; the database will not stop
      it. **Required before any physical deletion ships.**
      *Amended in RD-3a: `deleteObject` has one production caller now,
      `AssetService.discardUnreferencedDerivatives`, which deletes only
      derivatives no row references, never a source object, so the point
      stands. On Cloud Storage, deleting a key that is not there succeeds
      once a list proves the bucket (ADR-0156 Decision 2).*
      *Amended in PT-2b: a second caller, `AssetService.deleteOriginal`,
      deletes an upload's original once the photo is `REJECTED` or
      `QUARANTINED` at completion (ADR-0196). Such a photo never reached
      `READY`, so no generation can reference it (inferred from the state
      machine, ADR-0029 §6); the point stands for every other source.*
- [ ] **Unreferenced derivatives still need storage-side reconciliation.**
      **Partly closed in Phase 4C-3A-1** (ADR-0028 §8): when the final
      `PROCESSING -> READY` write loses **and the authoritative re-read shows
      durable deletion intent**, `completeUpload` deletes the normalized image
      and thumbnail it wrote, skipping any key that row references, and raises a
      sanitized `INTERNAL_ERROR` if a required delete fails.
      Two cases remain open. **A final-write loss without deletion intent
      deliberately deletes nothing** — ADR-0028 §8 has the reasoning: a one-time
      re-read cannot order a delete against a *future* owner of a deterministic
      key, and only monotonic deletion intent closes that. The second is a delete
      that throws on the deletion path.
      In both, the object is unreferenced **and the asset row does not name it**
      — the write that would have named it is the one that lost — so
      **row-walking retention cannot discover it**, and an earlier version of
      this entry was wrong to say the future retention worker would find it.
      Recovery requires storage-side reconciliation: a deterministic
      asset-prefix enumeration (`buildAssetStorageKey` makes the candidate keys
      derivable from the row even though the row does not carry them), or
      another durable cleanup mechanism. Not urgent — the objects are
      tenant-scoped and unreachable through any signed URL — but do not assume
      the retention worker covers it, and do not close this by making inline
      cleanup unconditional again.
- [ ] **A future in-place reprocessing feature invalidates the A-2 byte-stability proof.**
      ADR-0029 §6 proves that a `READY` asset's normalized object cannot be
      rewritten or removed by any currently implemented production path: the
      object is written by one statement inside `completeUpload`, both entry
      points accept only `PENDING_UPLOAD` and `FAILED`, the only exits from
      `READY` are `REJECTED` and `DELETION_PENDING`, upload credentials target
      the `original` variant, and the sole `deleteObject` caller is unreachable
      from `READY`. That is a statement about **today's code**, not a schema
      theorem, and only the two entry guards are pinned by a test.
      Any future feature that, for the **same** `MediaAsset` identity, permits
      `READY -> upload/retry/reprocess`, replaces normalized content in place,
      overwrites the deterministic normalized key, or physically deletes source
      content while a generation may still need it **must re-review paid
      submission safety before shipping**. Possible remedies at that point:
      versioned or content-addressed normalized keys, stronger retention
      ownership, or an explicit source lease. Do not implement any of them
      speculatively — the digest detects a changed source, it does not prevent
      one.
- [ ] **Phase 4C-3A-2 source identity must include `sha256`.**
      `buildAssetStorageKey` is deterministic from organization, property, asset,
      variant and extension, so a re-processed normalized JPEG for the **same**
      asset reuses the **same** `normalized.jpg` key with different bytes. Key +
      MIME equality would pass over a genuinely different source. Compare
      `storageKey`, `mimeType` **and** `sha256` against the locked observation,
      and fail closed in preflight when a supposedly executable `READY` source
      carries no usable content hash. **Required before the locked claim ships.**

## Phase 4B follow-ups

- [x] **Phase 4C MUST recover `QUEUED` generations that were never durably
      enqueued.** **Closed in Phase 4C-1a by removing the condition rather than
      recovering from it** (ADR-0024). There is no enqueue: `state = 'QUEUED'` is
      itself the acceptance condition, discovered by scan over the `(state)`
      index Phase 4A-2a added for exactly this. A row cannot be durable and
      undiscoverable, so no sweep is owed and no stranded state exists. What
      survives is narrower and is recorded in ADR-0024 §4: an audit-sink failure
      still leaves an executable row with no `generation.requested` entry. That
      is **not** mitigated today — see the next item, which is where the
      mitigation is owed.
- [x] **The canonical guidance specified the queue transport ADR-0024 removed.**
      **Closed in Phase 4C-1a**, by CTO authorization on PR #38, after automated
      review found that a later milestone following the guidance faithfully would
      rebuild the transport this one deleted. All four sources now agree:
      - `CLAUDE.md` — the stack line reads **"State-driven workers"**: the
        `SceneGeneration` row *is* the durable work item, there is no current
        broker, and introducing one later must supersede ADR-0024 rather than
        fall back to it as a default. The generation workflow now reads
        `Create idempotent generation attempt → Persist the SceneGeneration row
        as durable executable work → Worker discovers and claims an eligible
        SceneGeneration row → Generate scenes through WaveSpeedAI`, so it names
        both the durable artifact and how work is picked up, without implying a
        separate job record.
      - `docs/SystemArchitecture.md` — the queue technology line is a dated
        supersession recording that Redis/BullMQ, SQS and Azure Service Bus were
        each evaluated and rejected, so adding one later must supersede ADR-0024
        rather than fall back to a default; the asynchronous-generation section
        no longer describes an enqueue step.
      - `docs/architecture.md` and `apps/worker/src/bootstrap.ts` — corrected in
        the same milestone.
      Raised as a governance question rather than actioned unilaterally: an agent
      editing the constraints it is judged against, so they match what it has just
      built, is the wrong direction of authority. The CTO authorized it
      explicitly, which is what made the edit legitimate.
- [ ] **The milestone that adds provider submission MUST audit the paid call
      itself.** Phase 4C-1a made admission `create → audit` and accepted a
      consistency window: if the audit sink fails, the row stays durable,
      `QUEUED`, and therefore executable, with no `generation.requested` entry
      (ADR-0024 §4). Eligibility is state, never audit existence, and that is
      deliberate — gating execution on an audit row would let a failing sink
      silently cancel durable customer work.
      **The window is currently inert only because nothing submits**, which is a
      property of the system's incompleteness, not a safeguard, and it expires
      the moment execution lands. The submitting milestone must therefore emit
      its own audit entry for the provider call, so that **no provider charge is
      unaudited** regardless of what happened at admission. Until it does, an
      unaudited generation is a paid call waiting to be untraceable.
      **Required before any provider submission ships.**
      *Done for orchestrated attempts in GS-7c-1 (ADR-0096 Decision 3): the
      paid-submission gate writes `generation.submission_started` in the commit
      that moves the attempt to `SUBMITTING`, the only state anything is sent
      from, and a failed insert rolls the move back. What remains is the legacy
      executor's claim, which writes no such entry: nothing constructs it, and
      it must not send until it does.*
- [x] **Phase 4C-1b MUST define a separate, trusted, system-scoped execution
      persistence boundary.** **Closed in Phase 4C-1b** (ADR-0025).
      `SceneGenerationExecutionRepository` discovers eligible `QUEUED` rows
      directly from persistence, resolves `organizationId` through
      `VideoProject`, never accepts a tenant from any caller, adds no column, and
      leaves the tenant-facing `SceneGenerationRepository` untouched and
      organization-addressed. Discovery is read-only; the claim is a
      compare-and-swap proven against live PostgreSQL at two and eight
      concurrent callers.
- [ ] **The milestone that adds submission MUST recover abandoned `SUBMITTING`
      rows.** Phase 4C-1b's claim moves a row `QUEUED → SUBMITTING` immediately
      before the provider call, and deliberately adds no lease, heartbeat, or
      sweep (ADR-0025 §5). A worker that dies after claiming therefore leaves the
      row in `SUBMITTING` with nothing to move it: durable and visible, but
      stalled, and holding its request identity so the customer cannot re-admit
      the same request.
      The shape of the fix is already decided by the state machine rather than
      open: an abandoned `SUBMITTING` becomes **`SUBMISSION_UNKNOWN`**, because a
      crashed worker leaves genuine doubt about whether the POST reached the
      provider, and re-submitting on doubt risks paying twice. What the
      submitting milestone must add is the staleness detection — `updatedAt`
      already advances on claim, and nothing else writes a `SUBMITTING` row — and
      a threshold comfortably above the provider HTTP timeout.
      **Required before any provider submission ships.**
- [ ] **Every future transition that can compete with the claim MUST carry an
      expected-state predicate.** Phase 4C-1b's claim is a compare-and-swap:
      `UPDATE ... WHERE id = $1 AND state = 'QUEUED'`. Nothing else in the system
      writes `state` that way. The tenant-facing
      `SceneGenerationRepository.update` deliberately carries **no** state
      predicate — it persists what it is asked to persist, leaving legality to
      `assertTransition` — which is correct for a caller that has already read
      and reasoned about the row, and unsafe for a caller competing with a
      worker.
      Concretely: a cancellation implemented as
      `update(org, id, { state: "CANCELLED" })` will overwrite a row a worker has
      already claimed and may already have submitted, producing a `CANCELLED` row
      the provider is still billing for and a state the machine says is
      unreachable from `SUBMITTING`. The claim's transaction does **not** prevent
      this: it only guarantees the claim never returns a row it did not itself
      move, and a writer that starts after that transaction commits is entirely
      unaffected by it.
      So any milestone adding cancellation, abandonment recovery, retry
      scheduling, or completion writes must express the move as a conditional
      update naming the state it expects to replace, and treat a zero-row result
      as "someone else moved it" rather than as success. A method that cannot
      state which state it is replacing does not belong on that path.
      **HARD PREREQUISITE — required before any competing transition ships,
      cancellation first.**
- [x] **Phase 4B-1c (immutable generation request snapshot) must be merged
      before Phase 4C implementation begins.** Landed as the follow-up to the
      PR #32 review finding; ADR-0018 records the contract. Phase 4C is a
      **hard blocked** milestone until it is merged and verified on `main`.
- [ ] **Phase 4C worker must fail closed for a legacy generation missing its
      immutable snapshot fields.** `generationRequestFactsFrom` throws
      `INTERNAL_ERROR` for a row admitted before ADR-0018; those rows have no
      recoverable request and must **never** be reconstructed from the current
      storyboard or project. Phase 4C decides the normalized failure state and
      reason code for such a row — this milestone deliberately does not, because
      the state machine's failure vocabulary is the worker's contract.
      **Closed across Phase 4C-2A and 4C-2B**: preflight classifies such a row as
      `LEGACY_SNAPSHOT_MISSING` / `LEGACY_PROMPT_MISSING` and never reconstructs
      from current state (ADR-0026); both are `TERMINAL`, so
      `failQueuedPreflight` parks them durably in `FAILED_TERMINAL` with the
      exact reason as `normalizedErrorCode` (ADR-0027). What remains is only the
      orchestration that calls the two, which is Phase 4C-3.
      **Required before Phase 4C ships.**
- [ ] **Phase 4C worker must derive a fresh signed source-image URL from durable
      asset identity.** `SceneGeneration.assetId` is the reference; no temporary
      URL, signed URL, or storage credential is ever persisted on a generation
      (ADR-0018 §6). The worker resolves `assetId` → `MediaAsset.storageKey` →
      `ObjectStorage.createSignedDownloadUrl` at execution time.
      **Closed in Phase 4C-2A** (ADR-0026 §3): `prepareQueuedGeneration` resolves
      exactly that chain, returns the URL on an ephemeral artifact, and persists
      nothing.
      **Required before Phase 4C ships.**
- [x] **Phase 4C-2B must map preflight refusals to durable parked states.**
      **Closed in Phase 4C-2B** (ADR-0027). `preflightFailureStateFor` derives the
      durable state from `preflightDispositionFor` — `RETRYABLE` parks in
      `FAILED_RETRYABLE`, `TERMINAL` in `FAILED_TERMINAL`, both via
      `failQueuedPreflight`'s expected-state CAS on `state = 'QUEUED'`. **Both are
      parked.** The exact reason is persisted as `normalizedErrorCode` with
      `normalizedErrorMessage` explicitly `null`.
- [ ] **No actor performs `FAILED_RETRYABLE -> QUEUED`, and none may be added
      implicitly.** The edge is legal and deliberately unperformed: there is no
      scheduler, no timer, no retry loop, and Phase 4C-2B added none. A
      `FAILED_RETRYABLE` park records that a later *explicit* policy could
      legitimately re-queue the row once the world has changed — not that
      anything should do so on a timer, and not that the row may be left `QUEUED`.
      Any future retry or requeue implementation must express the move as an
      expected-state CAS naming `FAILED_RETRYABLE` as the state it replaces, and
      treat zero rows updated as "someone else moved it" rather than as success
      (see the hard prerequisite above). Legality is not evidence of an actor.
      **Required before any retry or requeue policy ships.**
- [ ] **Phase 4C-3 must complete this sequence before any paid provider POST.**
      In order: (1) check the prepared source URL is still fresh — Phase 4C-2A
      deliberately does not, because freshness is only meaningful immediately
      before the charge; (2) review the residual deletion race, since preflight
      guarantees only that the source was still the signed one at its final
      observation, and deletion can be requested after `PreparedGeneration`
      returns; (3) the paid-call gate; (4) `QUEUED -> SUBMITTING` CAS; (5) a
      durable `generation.submission_started` audit; (6) the provider POST.
      Phase 4C-2B added no orchestration: it supplies `failQueuedPreflight` for
      the refusal branch, and nothing calls it. Phase 4C-3 also owns submission
      ambiguity (`SUBMISSION_UNKNOWN`), which pre-provider persistence failure is
      explicitly **not** — a failed park leaves the row `QUEUED` to be
      rediscovered, because no request was ever sent (ADR-0027).
      **Required before any provider charge is possible.**
      *For orchestrated attempts, steps 2 to 5 are done at the gate in GS-7c-1
      (ADR-0096): it locks the source asset and its Property after the
      reservation, refuses one deleted, changed or no longer the prepared
      source, or a deleted Property (`SOURCE_INVALID`), moves the attempt and
      writes the audit entry in one commit. What remains of the deletion
      race is the one ADR-0030 accepted: a deletion requested after the
      gate's commit does not stop the send. Steps 1 and 6, the URL's
      freshness and the POST, are GS-7c-2b. GS-7c-2a (ADR-0097) finds the
      attempts to send and ends one whose preparation is refused for good.
      GS-7c-2b (ADR-0098) builds steps 1 and 6 for orchestrated attempts: the
      sender requires 300 seconds left on the URL before the gate, and makes
      one POST after it, through the only production caller of a provider's
      create POST. Nothing outside tests constructs the sender; open until it
      runs, since only then is a paid POST possible.*
- [ ] **A preflight-failure audit event, if wanted, belongs to orchestration.**
      Phase 4C-2B deliberately emits none: there is no provider POST in it, and
      coupling audit I/O into the persistence CAS would put a second failure mode
      inside the transaction that decides whether work is parked. The paid-call
      invariant is unchanged — a durable `generation.submission_started` audit
      must succeed **before** the provider POST. Decide during Phase 4C-3 whether
      a parked refusal also warrants an audit entry.
      *GS-7c-2a (ADR-0097 Decision 3) ends an orchestrated attempt's terminal
      preparation refusal with a transition event and no audit entry, as
      Transactions K and L release the Unit and cancel attempts with none.
      GS-7d-1 (ADR-0099 Decision 3) ends a waiting job that can never launch
      and releases its Units the same way, GS-7d-2 (ADR-0100 Decision 2)
      a generating job's attempt whose Property was deleted, and GS-7d-3a
      (ADR-0102 Decision 2) a deleted Property's launched job before its video
      is assembled. Still open.*
- [ ] **The 600-second preflight source URL TTL is provisional.**
      `PREFLIGHT_SOURCE_URL_TTL_SECONDS` was chosen for a pipeline nothing has
      run end to end. It must cover preparation, the claim, the POST and the
      provider's own fetch. Confirm or change it against a real submission during
      the Phase 4C-3 paid-call review. **Required before real provider spending.**
      *The sender's margin, `MIN_SOURCE_URL_REMAINING_MS` (300 seconds, half the
      URL's life; ADR-0098 Decision 4), is provisional with it.*
- [ ] **Capability re-validation at execution is identity-only.** Phase 4C-2A
      verifies the deployment still serves the admitted `providerName` and
      `providerModelId`, but cannot re-run `assertSettingsSupported`: that needs
      a discrete `negativePrompt`, and the snapshot stores only the opaque
      compiled prompt. A capability table edited under an **unchanged** model id
      — a resolution withdrawn, a duration range narrowed — would therefore not
      be noticed before submission, and the provider would refuse the request
      after being asked. Closing this needs either a discrete negative-prompt
      snapshot field or a capability-revision fact inside the request identity;
      both change an admitted-request contract, so neither belongs in a
      preflight milestone. Phase 4C-2A compares `providerName` and
      `providerModelId` only, and says so rather than claiming the table was
      revalidated. **Required before real provider spending ships.**
- [ ] **Phase 4C worker must fail closed when the source asset is missing or
      deleted.** `assetId` has no foreign key and assets may be removed under
      retention policy. A generation whose photo is gone is genuinely
      unexecutable and needs a normalized reason rather than a silent failure or
      a substituted image. **Required before Phase 4C ships.**
      *The paid-submission gate refuses such a source, and one whose
      Property is deleted, with a normalized reason (`SOURCE_INVALID`,
      ADR-0096 Decision 2). Ending the attempt for it is GS-7c-2 and GS-7d.
      GS-7c-2a (ADR-0097) builds the ending: once the sender (GS-7c-2b) calls
      it, a photo preparation finds gone, asked to be deleted, unrecoverable
      or missing from storage ends the attempt with that reason, and
      Transaction K releases the Unit. One deleted after
      preparation and refused by the gate, and a deleted Property's attempt,
      which discovery passes over, are GS-7d. The sender (GS-7c-2b, ADR-0098)
      calls the ending. GS-7d-2 (ADR-0100): a photo deleted after preparation
      is refused by the gate and ended by the next pass's preparation; a
      deleted Property's attempt is ended by the sender with
      `PROPERTY_DELETED`, and Transaction K releases the Unit. Nothing runs
      the sender until the pipeline command (GS-9).*
- [ ] **Phase 4C provider request construction must use the immutable
      `SceneGeneration` snapshot only.** Never the current `StoryboardScene`
      (recomposition deletes it) and never the project's current `aspectRatio`
      or `resolution` (both mutable after admission). Reading either could
      submit — and pay for — a request the customer never approved under the
      stored `requestHash` (ADR-0018 §3). **Required before Phase 4C ships.**
- [x] **Exactly one `CompiledPrompt` → provider prompt renderer may exist.**
      **Closed in Phase 4B-2b**: `renderPrompt` is that single implementation
      (ADR-0020), and Phase 4C-0a froze its output on the row so execution never
      re-renders (ADR-0023). Left unchecked until Phase 4C-1a's documentation
      sweep. The original entry follows.
      None existed at the time; Phase 4B-1c deliberately did not add one, storing
      the compiled prompt opaquely instead. The single implementation belongs at the
      provider boundary and must preserve ADR-0014's structural separation of
      preservation rules, system negatives, and user text. A second renderer
      anywhere is a defect. **Required before Phase 4C ships.**
- [ ] **PHASE 5 HARD PREREQUISITE — normalize the delivered video to the
      admitted `requestAspectRatio`.** The selected OpenVideo model documents no
      `aspect_ratio` parameter, so the capability is declared
      `COMPOSITION_OWNED` (ADR-0019): admission accepts and persists the
      requested ratio, and the provider is never asked for it. **Phase 5 is NOT
      complete while the product can accept a requested aspect ratio and
      silently deliver another one.** This is not an OpenVideo guarantee and must
      never be described as one. The admitted value is on the generation row as
      `requestAspectRatio` and needs no lookup.
- [ ] **Phase 4B-2b must render camera-motion intent into the positive prompt.**
      `cameraMotion` is declared `PROMPT_RENDERED` (ADR-0019 §8) because the
      model's documentation states the prompt controls motion. That declaration
      is a promise the type system cannot enforce; if 4B-2b does not render
      `CompiledPrompt.sceneFacts.cameraMotion`, the descriptor becomes a lie and
      must be changed to `UNSUPPORTED` instead.
- [ ] **WaveSpeedAI `preset` parameter — contract unresolved.** It appears in the
      official Quick Start example (`preset: "tuned"`) but not in the model's
      high-level parameter table, so its required/optional status and allowed
      values are unknown. Phase 4B-2a deliberately does **not** send it. Resolve
      against the authoritative API/schema material before any milestone adds it;
      an example is not a specification.
- [ ] **Earlier duration validation (UX follow-up, deliberately not done).**
      `DurationBounds` comes from the compose request body with no server-side
      clamp, so a caller can compose 1s or 30s scenes that only fail later at
      generation admission against OpenVideo's documented 3–20s range. Coupling
      Phase 3 composition to one provider's limits needs provider-aware
      composition, which the architecture does not have; admission remains the
      provider-specific authority. Revisit if the late failure proves confusing.
- [ ] **Replace the single-model environment check with a keyed descriptor
      registry.** Phase 4B-2a made `WAVESPEED_VIDEO_MODEL_ID` fail closed on any
      value other than `WAVESPEED_OPEN_VIDEO_MODEL_ID`, because a model id
      without a verified `VideoModelCapability` is an unvalidated request
      contract pointed at a paid endpoint. That is a **recorded deviation**
      (ADR-0019 §11): the variable is a configuration knob in name that accepts
      exactly one value. The exit path is a map from model id to verified
      descriptor, with the schema validated against the registry's keys instead
      of a single constant — adding a model then means adding a verified
      descriptor, and the check relaxes on its own with no further ADR. Admission
      selects by configured id; a persisted `providerModelId` resolves through
      the same registry, keeping the frozen-model invariant (ADR-0019 §10)
      unchanged. **Not built in 4B-2a**: with one model it would be speculative
      structure around a set of one. Belongs to whichever phase first has a
      second verified model to add.
- [x] **Pin the `PROMPT_RENDERED` camera-motion declaration to real renderer
      behaviour (Phase 4B-2b completion condition).** **Closed in Phase 4B-2b.**
      `renderPrompt` carries the requested motion into the prompt, and
      `capability.test.ts` asserts the descriptor's `cameraMotion` equals
      `PROMPT_RENDERED` *only if* the renderer demonstrably carries it and
      omits it when absent — so a renderer that stopped carrying motion would
      force the declaration to `UNSUPPORTED` rather than allow the test to be
      relaxed. Mutation-verified: removing the rendering fails 5 tests
      (ADR-0020 §3).
- [ ] **Managed-output reuse for an identical succeeded request.** Phase 4B-1a
      added `findLatestSucceededByRequestIdentity`, which prevents *automatic
      repeat spend* — but returning a succeeded attempt is not the same as
      returning a usable video. Reuse must additionally require a valid
      `outputStorageKey`, which nothing populates until Phase 4D. Until then,
      "reuse" means "do not silently pay again", not "here is your video".
      **Revisit in 4D.**
- [x] **The provider adapter sends fields the selected model may not accept.**
      **Closed in Phase 4B-2a** (merged as `be92596`). `mapToWaveSpeedRequest`
      now sends exactly `image`, `prompt`, `duration`, `resolution`, plus `seed`
      when supplied, pinned by an exact key-set assertion. `aspectRatio` was not
      dropped silently: it stays a request-identity and snapshot fact, and
      `AspectRatioSupport.COMPOSITION_OWNED` moves the delivery guarantee to
      Phase 5 composition, which is recorded above as a hard prerequisite.
      Phase 4B-2b then removed `negativePrompt` and `cameraMotion` from
      `ProviderGenerationInput` itself, so no unread field remains on the type
      that describes a paid request.

## Phase 4B-2b follow-ups

- [x] **The rendered prompt is not covered by the request hash (Phase 4C
      prerequisite).** **Closed in Phase 4C-0a**, and closed by pinning rather
      than by hashing. `requestRenderedPrompt` stores the exact provider prompt
      produced at admission; the worker submits it verbatim and never runs the
      renderer for an admitted attempt, so a renderer change applies to new
      admissions only. The 8-fact hash is deliberately unchanged — adding
      rendered bytes would break reuse and duplicate paid work (ADR-0023 §2).
      Nullable, never backfilled: a row predating the contract fails closed via
      `frozenExecutionPromptFrom` rather than being re-rendered with today's
      code. Mutation-verified.
- [ ] **Prompt length is unbounded and unmeasured.** Every generation carries
      roughly 600 characters of preamble before the customer's own words, which
      render last. The vendor publishes no `prompt` length limit, and no paid
      call may be made to discover one. If OpenVideo truncates or weights early
      tokens, the customer's styling request is the part most likely to be lost.
      Measurable in Phase 4C/4D once generations can be produced and compared;
      ADR-0020 records the reversal conditions rather than pre-emptively
      shortening the prompt and trading a product rule for unmeasured adherence.

## Business rules to confirm (later phases)

> This section predates the initial-release contract. Twenty-nine further business
> rules — contract term, billing cadence, annual prepayment, cancellation/refund,
> upgrade/downgrade, permanent-failure settlement, operator recovery, support
> hours and targets, the role matrix, the recovery-budget denominator, grant
> ceilings and self-escalation, Normal/HQ Unit eligibility, `disclosure.none`
> grant authority, in-flight Mode C, commercial-mutation authority, the Clean
> Master, additional-seat cancellation, mid-period purchases, downgrade fit and
> charged-recomposition quality, logo-only recomposition, storage blocks, storage
> blocks on downgrade, Scope semantics, Property assignment authority,
> role-fixed Scope, the `property.create` capability ceiling, fixed
> `MANAGER`/`CREATOR` creation-time assignments and protected group deletion —
> were settled later and are recorded under *Decision gates — CLOSED* below;
> *Decision gates — OPEN*, just above it, holds the regeneration-Unit gate. Read all three
> places; none is the complete ledger on its own.

- [ ] **Unit pricing model and platform margin.** Selling prices are **settled
      by ADR-0053** (plans, per-Unit package multipliers ×1.20 / ×1.50, rounding
      to the nearest ¥100 but never into a loss). What remains open is the
      **margin control**: ADR-0054 Decision 3 deliberately does **not** fix a
      minimum gross-margin percentage, because no measured business decision has
      set one. Until it does, the Safety Guard can be built with its inputs and
      its decision point but not its threshold. Requires measured provider cost,
      Google Cloud variable cost, payment-processing cost and FX buffer.
- [x] **Plan definitions: users, storage, monthly Units, concurrency, retention,
      branding, support tiers.** **Settled by ADR-0053** (plans, Unit packages,
      storage quotas, payment channels, SLA, support tiers) and **ADR-0052**
      (concurrency 1/3/5, retention lifecycle, logo on all plans). One figure is
      explicitly provisional: additional storage at ¥1,500 / +50 GB must be
      validated against measured production cost and egress before Commercial
      Launch. *The concurrent-job limit is recorded on each plan as
      `concurrentJobs` since GS-7a (ADR-0094).*
- [x] **Asset/output retention windows and deletion recovery period.**
      **Settled by ADR-0052 Decision 17:** source and normalized images while the
      property/project exists; scene videos 30 days after final completion;
      composition temp immediately; current final video until the customer
      deletes it; old final versions 30 days; customer-deleted content 30-day
      trash then physical deletion; Audit/Billing/Consent on the separate legal
      lifecycle of ADR-0053 Decision 7 (10/10/7 years).
- [x] **Exact AI-generated disclosure text and placement rules.** **Settled by
      ADR-0052 Decision 8.** Text: `本コンテンツは生成AIを使用して作成しています。`
      Mode A (default) whole video, bottom-right, white, no background box,
      subtle/low-opacity, ≈1.25% of video height, ≈3% right/bottom margin,
      scaling for landscape and portrait; Mode B first and last 2 seconds; Mode C
      omitted, gated by organization enablement + `disclosure.none` + per-video
      consent. The earlier `AI生成イメージ` label is superseded.
- [x] **Supported authentication providers.** **Settled by ADR-0052 Decision
      18:** the initial release is email/password with mandatory email
      verification, TOTP MFA and recovery codes, with MFA mandatory for `OWNER`,
      `ADMIN`, `permission.manage` and `billing.manage`. **Microsoft Entra ID SSO
      and Google SSO are post-release and explicitly retained on the roadmap**,
      together with organization-level SSO-required mode and possible
      password-login disablement for SSO-enforced organizations.

## Phase 0 interim choices to revisit

- [ ] Replace the interim operator-token auth (ADR-0004) with real identity,
      RBAC, and organization scoping (Phase 1).
- [ ] Introduce OpenTelemetry exporters; the Phase 0 logger is a local
      structured logger with redaction only.
      *Amended in RD-4b (ADR-0161 Decision 4): whatever exporter is chosen
      must not record the URLs of the worker's storage requests; see* Open
      in RD-4b*.*

## Phase 4C-3B-2G-1 — production stale-`SUBMITTING` threshold

`staleSubmittingAfterMs` — how long an attempt may sit at the provider boundary
before it is presumed lost — is **unresolved**. No default ships, deliberately:
the value depends on real provider latency distributions nobody has measured, and
a plausible-looking constant is how a guess becomes policy.

Too short and an ordinary slow provider response is mistaken for a dead worker,
converting a live paid submission into permanent uncertainty. Too long and a
genuinely crashed submission holds its reservation hostage.

Resolving it needs: observed p99 submission latency per provider and model, and a
decision about how much uncertainty the Safety Guard should carry while waiting.
A production caller must supply a validated `ReconciliationPolicy`; the domain
refuses to invent one. Tests use fixtures.

The reconciliation window itself is settled: configurable, at most 24 hours, and
the stale threshold must be **strictly** less than it.
*Amended in PT-14b2 (ADR-0241): the production worker takes the policy
from two settings, `RECONCILIATION_WINDOW_MS` and
`STALE_SUBMITTING_AFTER_MS`, required in production with no default,
and its start check refuses a policy `validateReconciliationPolicy`
refuses, as `RECONCILIATION_POLICY_INVALID` with the validator's
reason. No production value is written in the repository, whose tests
use fixtures: the threshold stays
unresolved, put to the product owner as Q1 on the card of 2026-12-09,
and is set where the worker's job is declared.*

## Phase 4C-3B-2G-2 — who supplies reconciliation evidence, and who runs the batch

Two unresolved items, both deliberately left open rather than guessed at.

**No producer exists for `ReconciliationResolutionObservation`.** The resolution
service consumes conclusive evidence; nothing yet obtains it. **The mechanism is
now DECIDED by ADR-0054 Decision 4** — authenticated webhook as the primary
low-latency path, **mandatory polling fallback** even when webhooks work, and
operator determination as break-glass evidence only; a webhook whose authenticity
cannot be verified is not authoritative and polling becomes the normal
authoritative path. **The producer itself is unbuilt**, and the polling cadence
and the provider's webhook authentication contract remain live-evidence gates.
What was already fixed, and is unchanged, is the *shape* it must normalize into:
two closed arms carrying a provider
reference or a retryability flag and a closed diagnostic code, with no HTTP
status, provider body, vendor enum, URL, credential or free text. A producer that
cannot express its finding in that shape has not established enough to resolve
anything, and should not call.

**Nothing schedules `runOnce`.** The batch runner exists and is deliberately not
a daemon: it does not loop, sleep, schedule itself or own a timer. Deciding what
does call it — cadence, concurrency across replicas, and what happens when a
batch overruns its interval — is an operational decision with its own failure
modes, and needs the stale-`SUBMITTING` threshold above resolved first, since the
same batch sweeps on it.
*Amended in PT-15a (ADR-0245): the production worker's one pass calls
maintenance's `runOnce` once per pass, with the pass size, and ends;
it does not loop, wait or start itself, and every production start is
refused until a route exists. Still nothing schedules it: what runs
the command again, how often and how many at once is the
job-declaration row's, behind A5 ("Open in PT-15a").*

**Related and separate:** an exhausted attempt's provider cost stays `UNCERTAIN`
permanently, and no path converts it. None honestly can without provider-side
actual-cost ingestion. A cost-accounting pass over the audit record is the right
owner; the lifecycle deliberately does not guess.

## Phase 5A — what the deliverable composition plan deliberately leaves open

Four items, each deferred with a reason rather than omitted.

**The composition profile is not frozen.** No codec, bitrate, frame rate,
transition, audio mix, crop, padding, letterbox, watermark or interpolation
algorithm is decided, and `UPSCALE`/`DOWNSCALE` are not implemented. The *inputs*
to that decision exist — the job records `targetOutputResolution` and each
attempt records its native-generation normalization facts — but the decision
itself is a product commitment nobody has made. Recording a guess would store a
policy nobody chose, as if someone had. **Phase 5B owns it, and must freeze it
before any byte is produced.**

**Nothing executes a plan.** `COMPOSITION_PENDING -> COMPOSING` and
`COMPOSING -> DELIVERABLE_VALIDATING` are legal in the state machine, reserved
from the generic repository, and have no actor. There is deliberately no
candidate-discovery query either: a queue with nothing draining it suggests work
is happening that is not. Phase 5B supplies both, together with the `ffmpeg`
adapter behind a port.

**No unit is consumed, and `GenerationJob.currentDeliverableVersionId` is never
moved by planning.** Both belong to Transaction G at
`DELIVERABLE_VALIDATING -> DELIVERABLE_READY`. **Implemented by Phase 5C
(ADR-0051)**, and still dormant: the transaction exists, nothing calls it, and
the rule it was deferred for is the rule it now enforces — a unit is consumed
only in the commit that makes a validated deliverable the customer's, and a
recomposition consumes none at all. Until then the customer keeps the video they
already have.

**A deliverable version carries no metadata beyond its fingerprint.** Anything
else — encoder settings, output dimensions, the final object's digest — is not
authoritative at composition-admission time, and a column populated later with a
value invented now is worse than an absent column. Phase 5B/5C adds what it can
actually prove.

**Deliverable-level media validation does not exist.** ~~Scene-level validity
(ADR-0044/0045) says nothing about whether the composed video is playable.
`ManagedOutputMediaValidation` is bound one-to-one to a `SceneGeneration`, so a
final deliverable needs its own record or a widened binding; which of the two is
a Phase 5C schema decision and is not pre-empted here.~~ **Resolved by Phase 5C
(ADR-0051):** its own record, `GenerationDeliverableValidation`, one per
deliverable *version*. The binding was not widened — that would have made every
existing row's `sceneGenerationId` optional and every existing query ambiguous.
The media vocabulary is shared verbatim; only the table is new.

## Phase 5A follow-up — two unlocked reservation reads under a Job lock

`lockJobAndSceneForTenant` and `lockRevisionRollbackChain` in
`packages/database/src/orchestration-repositories.ts` read
`generation_reservations.state` through a `LEFT JOIN` while holding
`FOR UPDATE OF j, s` / `j, s, r`. Those are plain MVCC reads, not row locks, so
they cannot participate in a lock cycle and are **not** a deadlock concern.

They are recorded because they are the same *class* of hole Phase 5A closed in
Transaction I: an authority value read without the lock that makes it
authoritative. Revision start requires `reservationState === "CONSUMED"` and the
rollback requires it too, so in both cases a concurrent release between the read
and the commit would be acted on stale.

Not fixed here, deliberately — changing either one alters revision-start and
rollback behaviour, which belongs to the phase that owns them and needs its own
mutation evidence. Whoever picks it up should also decide whether the reservation
belongs in those statements' `FOR UPDATE OF` list, which would be the smallest
correct fix given the system-wide Reservation → Job order.

## Phase 5B follow-up — the questions `BLOCKED` deliberately leaves open

Phase 5B introduced a terminal-for-this-phase state and, deliberately, no way
out of it. Three decisions were owed. **Two are now answered** — the operator
path by ADR-0052 Decision 20 and settlement by ADR-0052 Decision 19 — and are
kept below as answered records. The third entry, retry-reason history, is an
engineering note about an audited table nobody has needed yet rather than an
owed product decision.

**~~There is no operator path out of `BLOCKED`~~ — ANSWERED by ADR-0052 Decision
20.** The question of who may unblock, and whether unblocking is per-row or
per-cause, is decided: recovery is an **internal operator privilege** no customer
role reaches, the terminal row and its `blockCode` / `blockedAt` stay immutable,
recovery creates a **new** cycle rather than re-queuing the old row, the
**authoritative mutation unit is the individual row**, and a global
"unblock this cause and revert all rows" operation is forbidden. The audit fields
are enumerated there. **The tooling is unbuilt** and tracked as implementation
work below.

**~~No settlement policy exists for a permanently uncomposable deliverable~~ —
ANSWERED by ADR-0052 Decision 19.** If no technically valid Deliverable was
delivered, the reservation is **RELEASED**, never `CONSUMED`, and must not sit
pending indefinitely; VTaVision bears the cost already incurred. A blocked
recomposition preserves the customer's previous video and releases the reserved
unit, and `BLOCKED` must not bill differently from `INVALID_MEDIA` or
`INTEGRITY_MISMATCH`. **Built by GS-1 (ADR-0082)**: the block's own commit
fails an initial generation's job and releases its reservation, or returns a
replacement to the video the customer holds. No new state name was needed:
`FAILED_TERMINAL` and `DELIVERABLE_READY` already said it.

**Retry-reason history is not recorded.** `lastRetryCode` means exactly one
thing — why this work is currently deferred — so it is cleared on claim and on
block, and `attemptCount` is the only surviving evidence that earlier attempts
happened. If an operator ever needs to see *what* an attempt failed on three
tries ago, that is a separate audited table, not an overload of this column.

**A raised source-byte budget does not unblock what the old one refused.**
`MAX_DELIVERABLE_COMPOSITION_SOURCE_BYTES` is a deployment constant; a row
blocked with `SOURCE_BYTES_LIMIT_EXCEEDED` under the old value stays blocked
after it is raised, because nothing re-evaluates a blocked row. Whoever raises it
needs the operator path above first.

## Phase 5B follow-up — `s3:ListBucket` is a production-activation prerequisite

**Recorded, not wired. Blocks nothing until AWS storage is activated.**

The deliverable canonical probe distinguishes "nothing published here yet" from
"could not read" by normalizing AWS `NoSuchKey` into the object-store seam's
absence shape. That normalization only works if AWS actually returns `NoSuchKey`.

Without `s3:ListBucket` on the managed bucket and prefix, AWS returns
`AccessDenied` (403) for a key that simply does not exist. The application cannot
tell that apart from a genuine permission fault, so it stays `RETRYABLE_FAILURE` —
correct, but it means a fresh deliverable would defer forever and composition
would never start.

So whoever wires production AWS storage must grant the production S3 principal the
minimum `s3:ListBucket` permission for the managed bucket and prefix, and confirm
that a missing managed-output key returns `NoSuchKey` rather than `AccessDenied`
before enabling the composition runner.

Nothing in this phase creates a credential, an IAM resource, a bucket or a
scheduler, and `createS3MultipartClient` is still constructed nowhere in
production. This note exists so the requirement cannot be lost between here and
Phase 9.

## Phase 5C follow-up — what a terminal verdict deliberately leaves open

Phase 5C makes a deliverable's usability durable and publishes only on `VALID`.
Four decisions were owed. **None is still owed by this section.** Three have
been answered and are kept below as records rather than deleted: human review
before publication by **removal** (ADR-0052 Decision 2), settlement of an
unusable deliverable (ADR-0052 Decision 19), and the operator path out of a
terminal verdict (ADR-0052 Decision 20). The fourth,
`RECONCILIATION_HOLD -> CONSUMED`, is an **admitted policy** carrying a revisit
condition, not an open decision. Open product gates are listed in one place
only, under *Decision gates — OPEN*.

**~~Human review before publication is still missing~~ — SUPERSEDED by ADR-0052
Decision 2.** This item was written when `CLAUDE.md` required that AI output is
never published automatically and that human review and approval are mandatory.
That rule is no longer the product contract: there is **no final-video approval
workflow** in the initial release, because Transaction G delivers into the
customer's own private workspace and VTaVision performs no external publication.
Transaction G therefore needs **no approval gate**, and the absence of one is not
a defect to repair before activation.

The obligation this item was really protecting has not disappeared — it has
changed owner. What must stand between a validated deliverable and the customer
is the **AI-generated disclosure** (ADR-0052 Decision 8), which is unbuilt and is
tracked as implementation work below. Do not re-derive an approval gate from this
paragraph; it is kept as the record of a superseded decision, not as live work.

Still live from the original concern: **a deliverable that nobody ever looks at
is now a normal outcome, not an error state.** A delivered video the customer
never previews or downloads has still consumed its Unit (ADR-0052 Decision 4),
and no state machine should wait for a human that the contract no longer
requires.

**~~No settlement policy exists for a permanently *unusable* deliverable~~ —
ANSWERED by ADR-0052 Decision 19**, identically to its Phase 5B sibling. An
`INVALID_MEDIA` or `INTEGRITY_MISMATCH` verdict must **terminally settle and
RELEASE** the reserved unit; the customer consumes no Unit, keeps any previously
delivered valid video, and the internal failure class does not change the bill.
VTaVision bears the cost already incurred. **Built by GS-1 (ADR-0082)**, for
both verdicts and for an off-plan video, in the verdict's own commit.

**~~There is no operator path out of a terminal verdict~~ — ANSWERED by ADR-0052
Decision 20**, on the same terms as `BLOCKED`. The instinct recorded here was
right and is now the rule: re-validating immutable bytes against a frozen receipt
would reach the identical answer, so **the only recovery is a new composition
cycle**, initiated by an authorized internal operator, audited, per row, leaving
the original verdict untouched. **Unbuilt**, tracked below.

**`RECONCILIATION_HOLD -> CONSUMED` is admitted, and the alternative should be
revisited if reconciliation policy changes.** A validated deliverable the customer
is about to receive is treated as sufficient evidence to settle a hold, because
deferring instead risks a deliverable that can never be published if the hold
later resolves to `RELEASED`. If reconciliation ever gains a resolution that
*should* override a completed delivery, this branch is where that decision lands.

## Phase 5C follow-up — the AI-generated disclosure is still unrendered

**Recorded, not wired.** `CLAUDE.md` requires generated videos to display an
AI-generated disclosure by default. Composition profile v1 renders no overlay,
no watermark and no end card, and deliverable validation does not check for one —
it measures container, duration, dimensions and stream counts, and asserts
nothing about what the frames contain.

So the disclosure is unimplemented at every layer that could carry it: the
encoder does not draw it, the verdict does not require it, and publication does
not gate on it. Whoever activates publication owns closing that gap.

*Update (DS-5b-2b-1, ADR-0078): composition profile v2 draws Mode A over every
video it makes. The verdict and publication still do not require it (DS-6);
the work is tracked under "Render the AI-generated disclosure".*

*Update (DS-6a, ADR-0080): Transaction G now publishes a version only when its
composition's frozen profile drew the version's mode. The verdict does not
examine the frames for it, by design: the evidence is the profile.*

*Update (DS-6b, ADR-0081): the verdict now requires the video to be its
composition's frozen frame size, the size the disclosure image was made for,
and its job's admitted length within one frame. Mode A is rendered and gated
at every layer; nothing in production runs it.*

**The placement rules are no longer open.** ADR-0052 Decision 8 fixes the exact
text, the three modes and Mode A's geometry, so this is implementation work
against a settled specification — not a decision still to be made. The earlier
cross-reference to *Business rules to confirm* is stale; that item is closed.

## Found in Phase 6F — a provider-output race test asserts too much

- [x] **Make "gives two PROCESSING runners one history and at most one
      transfer" deterministic** (`tests/integration/provider-output-orchestration.db.test.ts`).
      Done after GS-4b, whose CI it failed twice: each runner's poll now waits
      until both have polled, and a runner loads the attempt before it polls,
      so both runners load it as `PROCESSING`. Run alone, it had failed 14 of
      15 runs on main and then passed 30 of 30.
      It races two runners with `Promise.all` and asserts the loser answers
      `INGESTION_ALREADY_CLAIMED` or `ALREADY_VERIFIED`, and that exactly one
      transfer ran. A legal interleaving breaks both: when the second runner
      loads the attempt after the first one's ingestion claim has committed, it
      sees `OUTPUT_INGESTING` and takes the resume path, which transfers
      directly by design (there is no I/O lease). It then finalizes as
      `OUTPUT_VERIFICATION_REPLAYED`. The product behavior is correct: one
      history, one verified output, and a second copy to the same deterministic
      key. Only the test is wrong. Seen once in a full local run during Phase
      6F, which does not touch this code; the re-run passed. The fix is a
      test-only change: hold both runners until each has loaded the attempt, or
      add this interleaving as its own deterministic case.

## Found in GS-3 — a cross-phase lock test waits on a timer

- [x] **Make "serializes against a Phase 2F-1 cost admission holding the same
      locks" deterministic** (`tests/integration/submission-outcome.db.test.ts`).
      Done after GS-4b: the gate's session signals once its facts are loaded,
      and the write starts after that signal instead of after 100 ms.
      It opens the paid-submission gate's transaction, waits 100 ms
      (`breathe(4)`) for it to take its locks, starts an outcome write and
      asserts the write is still blocked. Under load the gate's transaction can
      still be waiting for its first lock after 100 ms, so the write takes the
      locks first and finishes: a legal interleaving, and the product's
      serialization holds either way. Seen once in a full local run during
      GS-3, which does not touch this code; the file then passed three runs
      out of three. The fix is test-only: signal from inside the gate's
      session once its facts are loaded, and start the write after that.
- [x] **The four such waits in `reconciliation.db.test.ts`.** Done in
      AT-9b: one failed main's database job after AT-9a merged (the lock
      holder had not yet taken its lock after 100 ms). Each holder now
      signals once it holds its locks, and the test races that signal
      against the holder itself, so a failing holder still fails the test.
- [ ] **Eleven more waits of 100 ms for a transaction to take its locks**
      (`breathe(4)` in `generation-concurrency`, `paid-submission-authorization`
      and `submission-outcome` `.db.test.ts`). Each can fail the same way under
      load, and each has the same test-only fix, best as one shared helper
      with the reconciliation tests' `lockSignal`. In the same pass, the
      reconciliation test that discovery takes no lock would report a
      regression only as the holder's transaction timeout; asserting that
      discovery finishes before the holder releases would name it.

## Found in GS-7d-2 — a Property rename can undo its deletion

- [x] **Make a Property's rename and deletion conditional writes.** Done in
      ADR-0101 (no migration), approved by the product owner on 2026-10-29
      ("直す"): `updateDetails` writes only the fields a rename names and
      `markDeleted` the status alone, each only while the Property is in the
      organization and not deleted; a lost race is answered `NOT_FOUND` with
      no audit entry. `PropertyRepository.update` is gone. No route reached
      either write, so no customer met the bug.
      `PropertyService.update` read the Property, then wrote the whole row
      back, its `status` included, by id alone; `remove` did the same with
      `DELETED`. A rename that read the Property before a deletion saved
      therefore wrote `ACTIVE` back after it: the Property reappeared, while
      its photos stayed asked to be deleted. Found by GS-7d-2's review.
- [x] **Make a Property's deletion, its photos' deletion requests and its
      audit entry one commit.** `PropertyService.remove` marks the Property
      deleted, then asks for each photo's deletion, then writes its audit
      entry, each its own statement. A failure between them leaves photos not
      asked to be deleted, or no audit entry, under a deleted Property, and a
      retry is answered `NOT_FOUND`, so nothing finishes it. Found while
      writing ADR-0101; a product change, to propose before a route deletes a
      Property.
      *Amended in PT-3c: a route now deletes a Property (ADR-0202); the
      three writes are still separate. Usage already leaves photos under
      a `DELETED` Property out (CTO call C8), so what a failure leaves is
      unmarked photo rows or a missing `property.deleted` entry. The CTO
      decided, when PT-3c merged: one transaction, in the next
      milestone, PT-3c2, before PT-4; an integrity fix, not a product
      change (ADR-0202 Decision 5).*
      *Done in PT-3c2: `PropertyRepository.markDeletedWithPhotos` writes
      the photos' deletion requests (one conditional `UPDATE` with
      `requestDeletion`'s predicate), the Property's status and the
      `property.deleted` entry in one READ COMMITTED transaction. A
      failure writes none of them, and a Property deleted already
      answers `NOT_FOUND` with its photos' write taken back. The photos
      come first, as the paid-submission gate locks an asset before its
      Property (ADR-0096), so the two cannot wait on each other in a
      cycle. No organization row lock is taken: the audit row's foreign
      key takes `FOR KEY SHARE`, which the storage admission's
      `FOR NO KEY UPDATE` (ADR-0200, ADR-0201) does not block. A photo a
      completion holds is waited for and marked only if still not
      asked; a completion waiting on a marked photo loses its race. No
      migration; members see the same outcome.*

## Found in GS-9a — a `Date` parameter in raw SQL depends on the session's time zone

- [ ] **Compare and write raw SQL instants in UTC whatever the session's time
      zone.** Prisma sends a `Date` parameter as `timestamptz`, and every
      `DateTime` column is `timestamp(3)` holding UTC with no zone. PostgreSQL
      converts between the two in the session's `TimeZone`, so a raw
      comparison or write is right only in a UTC session. Every environment
      runs in UTC today (the CI service and the local database), so nothing
      is wrong yet. In a session set to `Asia/Tokyo` the launch window's start
      moved by nine hours until GS-9a turned its parameter to UTC (ADR-0105).
      Unchanged, as of GS-9a:
      - comparisons with a `Date` parameter: the claims' `nextAttemptAt` and
        `leaseExpiresAt` (composition execution, deliverable validation,
        media validation lifecycle) and reconciliation's
        `reconciliationDeadlineAt` and `submissionBoundaryEnteredAt`;
      - writes of a `Date` parameter: `failedAt`, `releasedAt`, `resolvedAt`
        and `nextAttemptAt` (attempt failure settlement, deliverable failure
        settlement, media failure resolution, failed-job scene closure, and
        both job endings);
      - every raw `CURRENT_TIMESTAMP` written to such a column: the
        `"updatedAt" = CURRENT_TIMESTAMP` of raw updates, and the `createdAt`
        and `updatedAt` of two raw inserts (20 uses in 9 repositories).
      Casting each parameter as GS-9a does covers the first two kinds only;
      `CURRENT_TIMESTAMP AT TIME ZONE 'UTC'` would cover the third. Having the
      database client set its sessions to UTC covers all three at once. A
      product change, to propose before any deployment whose database is not
      on UTC.

## Found in GS-9c — the development pipeline cannot tell a tunnelled database

- [ ] **Mark a development database positively before the pipeline command
      acts on it.** The command refuses a `DATABASE_URL` that is not on this
      machine and a database holding any attempt of another provider
      (ADR-0108 Decision 6). A shared or production database reached through
      an SSH tunnel or a port forward to `localhost`, holding no attempt of
      another provider, passes both, and the command would then publish
      videos and consume Units on every organization in it. A row or setting
      written only by the development setup, which the command requires,
      would close this; it needs a schema change. Found by GS-9c's review; to
      propose before anyone but the team runs the command.

## Open in GS-10 — starting a project's video again

- [ ] **Decide whether a project with a video in progress or delivered may be
      started again.** Before GS-10b each start with a new key reserved its
      Units, so pressing start twice reserved twice, and the price of making a delivered
      video again is not set (ADR-0052 says only that a regeneration uses
      more Units). Put to the product owner on 2026-10-30 with three options:
      only after a failure (recommended), also after delivery as a new video
      at its full Units, or at any time. GS-10b (ADR-0110) applies the
      recommended answer while the question is open: a project is started
      again only once its video ended without one and its Units came back.
      Another answer changes `holdsItsProject` (ADR-0110 Decision 1); after
      delivery also needs the new video's price.

## Found in GS-12b-2 — the browser test cannot decode the delivered video

- [x] **Decide how GS-13 proves the delivered video plays.** Playwright's
      bundled Chromium has no H.264 decoder (`canPlayType` answers nothing for
      `avc1`), so it cannot play the delivered video (ADR-0117 Decision 4).
      Either the test proves the player's link serves the video (`206`,
      `video/mp4`) without decoding it, or CI installs a browser that decodes
      H.264. Decided with GS-13's gap analysis.
      *Decided in the GS-13 gap analysis (2026-11-06): the test proves the
      player's link serves the video and that the downloaded file decodes, by
      FFmpeg, as H.264 at the project's size and length; no other browser is
      installed. Built in GS-13c-2 (ADR-0124).*

## Found in GS-13's survey — the flow cannot yet be clicked through

- [x] **No page starts a photo's analysis.** The review page shows an uploaded
      photo as "Not analyzed yet" and offers nothing; only
      `POST /api/properties/{p}/assets/{a}/analysis` starts one, so no photo
      can be approved and no video made from the pages alone. Put to the
      product owner on 2026-11-06 (a button on the review page recommended);
      GS-13b builds what they decide. *Decided 2026-11-08: a button on the
      review page, analyzing only when pressed. Built in GS-13b (ADR-0122).*
- [ ] **Retry a failed or abandoned analysis from a page.** The review page
      offers its analyze button only for a photo with no analysis (GS-13b,
      ADR-0122). A photo whose analysis failed shows its reason and nothing
      to do; one whose request ended before the analysis did keeps a
      `PENDING` analysis and reads "Analysis in progress." with no end. The
      same route would try either again, since it reuses such an analysis,
      but a `PENDING` one may still be running, and two requests for one
      photo each call the analyzer (*Deduplicate concurrent analysis work*,
      above). Offering a retry, and telling an abandoned analysis from a
      running one, is still to decide.
- [x] **The start admits a storyboard whose scenes the route cannot make.**
      Composition takes the scene bounds a member types, and the start checks
      the quality a route offers but not its scene lengths: a storyboard of
      3-second scenes started on the test route (5 to 15 seconds) reserved its
      Unit, found no route at launch (`NO_ROUTE`) and waits with no end (the
      waiting job refused for configuration, below). A reservation pending
      with no end is what ADR-0052 Decision 19 forbids, so this is a defect
      to fix before GS-13c and before any activation, not only a question;
      the start is offered only in development with the test provider
      (ADR-0111), so no customer can reach it yet. Put to the product owner
      on 2026-11-06, with the start refusing such a storyboard before it
      reserves anything recommended. *Decided 2026-11-08: the start refuses
      it, naming the lengths a scene may be and the scenes that are not.
      Built in GS-13c-1 (ADR-0123), with the planner's own route
      qualification.*
- [ ] **Let a member fix a storyboard whose scenes the route cannot make
      without a new project.** Composition shares a project's length between
      its approved photos; the shortest and longest scene a member types only
      bound the split. A project's length is fixed at creation and no page
      withdraws an approval, so the start page (GS-13c-1, ADR-0123) can offer
      only a new project of another length, or, for scenes too long, more
      photos. Whether a member may edit a project's length, choose which
      approved photos a storyboard uses, or be warned when composing, is a
      product decision still to make.

## Open in GS-11a — how a new version of a delivered video shows its progress

- [ ] **Decide what the customer sees while a new version of a delivered video
      is made.** A revision moves its job back through generating, composing
      and validating with the delivered version kept current, and a failed one
      leaves that version current (ADR-0052 Decision 19). ADR-0113 shows such a
      job as completed, with the Units it used, until it ends: the delivered
      video is still the customer's. Whether the page also says a new version
      is being made, its phase and its own Units is decided with regeneration
      (and its price, above), which nothing a customer can reach starts yet. It
      may add a phase to UXFlow's; that is a product decision. Found by
      GS-11a's review. The preview (GS-12b, ADR-0116) follows the progress:
      the delivered version is watched while a new one is made and after one
      fails, since a failed one rolls back to it.

## Open in AT-8a — stepping down and leaving an organization

- [ ] **Decide whether a member can change their own role or leave an
      organization from the product.** The membership service lets an `OWNER`
      demote or remove itself while another `OWNER` remains (ADR-0057,
      ADR-0059), and no other member can leave by themselves. The members
      page offers neither: it changes only other members' roles (ADR-0139),
      since one press would take away the authority to undo it. Whether a member
      may leave, whether an `OWNER` may step down there, and what leaving
      does to a member's Properties and pending invitations is a product
      decision. It does not block the accounts-and-team plan: a member whose
      ceiling covers theirs can make the change for them.

## Open in AT-8b — a removed member's pending invitations

- [ ] **Decide whether removing a member also cancels the invitations they
      sent.** Since ADR-0137 an invitation is accepted only while its inviter
      is a member who may still give its role, so a removed member's pending
      invitations can no longer be accepted, yet they stay pending and hold
      their seats until an `OWNER` or `ADMIN` cancels them or they expire
      after 7 days (ADR-0140). If the person is invited again and rejoins
      within that time, those invitations become acceptable again, within
      their new role's ceiling. Cancelling them with the removal, or on the
      inviter's demotion (ADR-0139), would free the seats at once; it is a
      product decision, and it does not block the plan: the members page
      lists them with a cancel button. Either way, an acceptance reads the
      inviter before its transaction, so one already past that check when a
      removal commits still joins.
- [ ] **Decide whether a role change or removal should lock the actor's own
      membership.** `memberships.changeRole` and `memberships.remove` lock
      the member they change, not the one acting (ADR-0059), so an `ADMIN`
      demoted at the same moment can still finish a change it started as an
      `ADMIN`. The organization's MFA setting already re-reads its actor
      under a share lock (ADR-0065 Decision 19). The window is one request
      wide; it does not block the plan.

## Open in AT-9a — who sees a group's members

- [ ] **Confirm that `group.view` alone shows a group's members without
      their addresses.** ADR-0060 lets `group.view` list a group's members.
      The groups page shows their names and roles, and their addresses only
      to a viewer who also holds `member.view` (ADR-0141). Every template
      holding `group.view` also holds `member.view`, so this matters only for
      a `CREATOR`, `VIEWER` or `BILLING` member granted `group.view` alone.
      Showing them the addresses, or nothing about the members, would be a
      one-line change. It does not block the plan.

## Open in AT-9b — renaming and deleting a group

- [ ] **Audit a role change or removal posted without `from`.** The members
      page's routes answer a missing or invalid `from` with `member-changed`
      or `removal-member-changed` before asking the membership service
      (ADR-0139, ADR-0140), so a member without `member.manage` who posts
      such a form is refused without an audit entry. The groups page's
      rename asks the permission first (ADR-0142). Only a crafted post
      reaches this, and the page never sends one. Asking the service first
      would audit it; it does not block the plan.
- [x] **Offer Delete only on groups the viewer may delete, once groups carry
      permissions (AT-11).** Done in AT-11c (ADR-0148 Decision 2): Delete,
      Add and Remove are decided per group, under the grant ceiling of what
      the group gives. The groups page's `mayDelete` was decided once
      for the organization: `group.manage` and the `OWNER` or `ADMIN` role
      (ADR-0141, ADR-0142). The grant ceiling can refuse an `ADMIN` one
      group's deletion when the group carries a permission the `ADMIN` may
      not take from a member (ADR-0061). Groups carried none until AT-11, so
      until then the page offered Delete exactly where it succeeded. AT-11
      was to decide it per group, or say why the page offered it anyway.
      The same held for adding and removing a member (ADR-0143): the
      overview asked `group.manage` and the role-assignment ceiling, not the
      grant ceiling of what the group gives or takes.

## Open in AT-11b — `disclosure.none` on a member's permissions page

- [ ] **Confirm that `disclosure.none` is not offered before Mode C.** A
      member's permissions page offers an `OWNER` to give every other
      permission the ceiling allows, but not `disclosure.none`, and its
      grant route refuses it (ADR-0147 Decision 3): Mode C, its
      organization enablement and per-video consent are not built, so the
      grant would authorize nothing yet. The Mode C milestone should offer
      it, saying what it allows. Taking back a grant of it is offered. It
      does not block the plan.
- [ ] **Refuse before reading the member when the poster's role reaches no
      one.** `PermissionGrantService` and the role change read the target
      membership before the role-assignment ceiling (ADR-0058, ADR-0139). A
      `MANAGER`, `CREATOR`, `VIEWER` or `BILLING` member an `OWNER` has
      given `permission.manage` therefore gets "not a member" for an id that
      is not one and "you cannot" for one that is, which tells a member
      without `member.view` who belongs (ADR-0147). Ids are random and each
      probe of a real member is audited. Refusing such a poster before the
      read, as one without `permission.manage` already is, would close it
      for every route. It does not block the plan.

## Open in AT-11c — a group's permissions on the groups page

- [ ] **Confirm that a member given `permission.manage` whose role reaches
      no one may change the permissions of a group with no members.** The
      group service asks the ceiling of each member a change reaches
      (ADR-0061), so a `MANAGER`, `CREATOR`, `VIEWER` or `BILLING` member an
      `OWNER` has given `permission.manage` reaches only a group with no
      members, with what it holds, and the groups page offers exactly that
      (ADR-0148). It reaches no member: whoever adds one later must pass the
      ceiling on everything the group gives. Refusing them every group, as
      a member's permissions page refuses them every member, would be a
      one-line change in the service. It does not block the plan.

## Open in RD-1 — decisions the production readiness plan leaves open

Found by the plan's survey of `main @ 148b6f6`
(`docs/production-readiness-gap-analysis.md`). None blocks the plan; each
blocks activation. The production email service is tracked below, under
*Decision gates — OPEN* (from AT-1).

- [ ] **Choose the Google Cloud project and region.** ADR-0054 Decision 1
      settles Google Cloud, but no document names a region or a rule on
      where customer data may be kept. The plan's proposal recommends Tokyo
      (`asia-northeast1`); the product owner decides.
- [ ] **Check generation against ADR-0052 Decision 15's prohibited-content
      categories.** Decision 15 blocks generation for eleven categories, the
      last "anything explicitly prohibited by the active Provider's
      applicable-use policy"; refusal happens "before a paid Provider call
      wherever reasonably possible", and "a moderation-blocked request must
      not consume a Unit". Nothing checks a prompt or a photo for any of
      them: the offline prompt moderator checks only the preservation and
      integrity rules (ADR-0014), and Decision 15 keeps the two checks
      apart. The vendor is the product owner's to choose; the plan's
      proposal suggests one behind a port of its own. The offline
      moderator's entry under Phase 3C-3 is about the integrity rules only.
- [ ] **Confirm the primary provider route.** The route table names fal's
      H3 Max as the current default Normal route and WaveSpeed OpenVideo as
      the economy and fallback route
      (`packages/domain/src/authorization/routing.ts`), while ADR-0054
      Decision 2 calls WaveSpeed the primary candidate. Part 2 of the plan
      builds result polling for the route the product owner confirms.

## Open in RD-2b — how readiness is limited

- [x] **Give the readiness probe a limit of its own, or decide it has
      none.** ADR-0152 Decision 2 leaves a probe with its client's limits
      alone: a query on a connection the app holds waits for a database that
      says nothing, and the request has no answer. Two ways are open. A
      one-shot timer in the app's own code, which CLAUDE.md admits only by
      explicit CTO authorization and the scheduler guard would have to name.
      Or limits of the client's own, such as Prisma's `connect_timeout`,
      `pool_timeout` and `socket_timeout` on a client that readiness alone
      uses, which need no timer here but cost a second pool in each web
      process, and answer for the database and not for the app's own
      client: an app whose own pool has nothing to give would read ready.
      The storage probe needs the same answer for each adapter. RD-2c is to
      propose which. *Decided in RD-2c (ADR-0153): limits of the client's
      own, on a client made for readiness. What it leaves open is below.*

## Open in RD-2c — what the readiness limit leaves open

- [x] **Limit the Google Cloud Storage adapter's `exists`.** Readiness asks
      the chosen storage adapter about one key, with that adapter's limits
      alone (ADR-0153 Decision 2), so an `exists` that never ended would
      leave the readiness request without an answer. The two development
      adapters ask over no network. RD-3 adds the first production adapter:
      it is to decide how its `exists` is ended, within the rule on timers,
      and to measure it against a stand-in that says nothing.
      *Decided in RD-3a for the request the adapter sends (ADR-0156
      Decision 3): `exists` is one list in the bucket, given gaxios's own
      `timeout` of 3 seconds, a setting of the client's, with no deadline in
      the repository's code. Against a stand-in that says nothing it ends
      after 3.0 seconds, asked once, as `STORAGE_TIMEOUT`, for every caller
      of `exists`; readiness asks it once RD-3c wires the adapter in. The
      credential RD-3c adds is fetched by a request of its own, whose limit
      is open below (Open in RD-3a).*
      *Amended in RD-3c (ADR-0158 Decisions 4 and 8): the token's request is
      limited by gaxios's own 3 seconds too, so `exists` waits at most the
      two limits, about six seconds, when a token must be asked for. RD-3d,
      not RD-3c, wires the adapter in.*
      *RD-3d (ADR-0159) wires it in. In a real production build, a store
      that never answered was read as `STORAGE_TIMEOUT` at about 3.0 seconds
      (Decision 7).*
- [ ] **Decide whether the web app's own database client is limited.** It
      keeps Prisma's defaults: 5 seconds to open a connection, 10 to wait
      for one from its pool, and no limit on a query it has sent (ADR-0152
      Decision 2). A request whose query the database never answers
      therefore waits until whatever is in front of the web app gives it up.
      Readiness no longer waits with it, and does not see it either: an app
      whose own pool has no connection to give reads `ready` (ADR-0153
      Decision 1). A limit would be set in the deployment's `DATABASE_URL`
      or in the database, and belongs with the deployment, in part 2 of the
      production readiness plan. Since RD-2e readiness asks that client to
      connect, and waits for its first connection by that client's own
      settings (ADR-0155 Decision 3): with `connect_timeout=0` and
      `pool_timeout=0` in the address, a first connection that is never
      answered leaves the readiness request waiting, as it leaves the
      app's own. Once that client has connected readiness asks nothing more
      of it, and still does not see a pool with nothing to give.
- [ ] **Set the readiness limit against what watches readiness.** The
      probe's database client is given 3 seconds to open a connection, 3 for
      an answer and 4 to wait for its one connection (ADR-0153 Decision 1).
      The 3 was chosen with no deployment to measure: what asks for
      readiness in production, how often, with what limit of its own, and
      whether several ask at once are not known until part 2 of the
      production readiness plan. Requests that arrive together take the one
      connection in turn, so with a database that answers slowly one of them
      can read `503` by `P2024` though every answer came in time. Part 2 is
      to set the seconds, and to decide whether requests that arrive
      together share one pending question. Since RD-2e the first connection
      of the web app's own client is one more step, and not within those
      seconds: 5 by Prisma's defaults, or what the deployment's address
      sets (ADR-0155 Decision 3).
      *Amended in RD-3d (ADR-0159 Decision 8): with Google's store, the
      storage check is one list in the bucket per readiness request, an
      operation Google charges for, and waits up to about six seconds when a
      token must be asked for. How often readiness is asked bears on both.*
- [x] **Have readiness, or the start check, refuse an address the web app's
      own client cannot read.** The probe's client is given the address
      taken apart and put together again, with four settings replaced
      (ADR-0153 Decision 1). That puts right two kinds of address Prisma
      refuses: one that does not begin with `postgresql://` or
      `postgres://` as written (`P1012`), and one whose own value for
      `connection_limit`, `connect_timeout`, `socket_timeout` or
      `pool_timeout` it cannot read (`P1013`). With either, the web app's
      own client can ask nothing and readiness reads `ready`; before RD-2c
      readiness asked that client. The environment check passes both, and
      the start check asks only whether `DATABASE_URL` is set. RD-2e is to
      decide where it is refused; RD-2d, which was to, was split for size
      and did the start alone (ADR-0154). *Decided in RD-2e (ADR-0155): the
      readiness probe asks the web app's own client to connect, once the
      database has answered the probe's own. Such an address reads `503`,
      with `P1012` or `P1013` in the log. The start check does not refuse
      it. What that leaves open is under "Open in RD-2e".*
- [x] **Decide whether a request that fails for a reason the app does not
      know is logged.** Measured in RD-2c with an address the web app's own
      database client cannot read: a sign-in was answered `Sign in failed`
      and nothing was logged for it but the development server's own lines,
      for the route's compile and for the request. The sign-in route gives
      that answer to any error caught in its `try` that is not the app's
      own, and logs none (`apps/web/src/app/api/auth/login/route.ts`).
      `appErrorToResponse` (`apps/web/src/lib/http.ts`) answers an error it
      does not know as `INTERNAL_ERROR` and logs none either; of its 65
      calls under `apps/web/src/app`, 16 pass it a caught error. What else
      those routes do with the error, and the other routes, were not
      examined. Readiness read `ready` meanwhile (the item above), so
      nothing told an operator why no one could sign in. No milestone of
      part 1 of the production readiness plan names it. Since RD-2e
      readiness reads `503` with such an address and logs its code
      (ADR-0155); what the routes log of an error they do not know is as
      open as before.
      *Amended in RD-9a: still open, and not RD-9's. Since RD-7d a limiter
      that cannot answer ends in the route's own failure, and since RD-8a
      it is rethrown as a plain error (`withoutLimiterText`) and logged
      nowhere, so a database outage on the limiter refuses sign-ins and
      uploads with nothing in the log; the answer's `requestId` is logged
      nowhere either.*
      *Decided in the unknown-failure PR (ADR-0177): such a request is
      logged, as is one answered with a 5xx `AppError`. One `error` line,
      from the component `request`, carries the route, the `requestId` a
      JSON answer sends, the error's name and code and its cause's name,
      never its message, where a logged catch takes the error.
      `appErrorToResponse`, the six form fallbacks, sign-up's and
      sign-out's catches, the two routes that rethrow, the five Property
      pages and the security page write it. Where `withoutLimiterText`
      wraps the limiter (sign-in, its code step and `limitJsonRequest`),
      its failure is named `RateLimiterUnavailable` and keeps its
      original's code and name; a database outage reads `causeName:
      PrismaClientInitializationError` and `code: UNEXPECTED`. A parsed
      guard holds every catch of a route file, server page and
      `lib/mfa.ts` to one of four shapes: it logs first, reads a body,
      rethrows all but a code whose default status is 4xx (pages only),
      or is the one listed exception. CI's image smoke requires the line
      for a sign-in against its stand-in database. What it leaves open
      is under "Open in the unknown-failure PR".*
- [x] **Have the reading of the rule on timers confirmed.** ADR-0153
      Decision 1 reads CLAUDE.md's rule on timers as not reaching a
      deadline a client keeps for its own question. The reading was the
      decision's own: no authorization under the rule had been given when
      it was written. Put to the product owner on 2026-11-16, with the
      limits of the same kind named: the deadline the media process runner
      gives Node.js for a process, the two defaults of the web app's own
      database client, and those the storage, mail and scanner clients
      will need. *Answered by the product owner on 2026-11-16 (UTC) in the
      CTO thread. The decision card asked
      「接続や問い合わせを打ち切る時間制限(タイムアウト)を、
      タイマー禁止ルールの対象外としますか?」 and the option chosen was
      「対象外とする」, which read: 「このまま進めます。
      今後も1回の問い合わせを打ち切る時間制限は確認なしで設定します。」
      So a time limit that ends one connection or one query is outside the
      rule, and is set without asking again. A timer written in the sources
      the scheduler guard reads is still refused, and a new deadline
      written there is not what the card described: it would have to be
      put to the product owner on its own (ADR-0153 Decisions 1 and 3).*

## Open in RD-2d — a start the start check does not see

- [ ] **Decide whether the web app may be started with `NEXT_PHASE` naming
      the build.** Next.js does not run the start hook for such a server,
      so the start check does not see it (ADR-0151 Decision 1). Readiness
      says what the check refuses of it and logs that, where its
      environment can be read (ADR-0154), but the server is not ended, and
      serves whoever reaches it. Taking the variable out before Next.js
      reads it, or refusing to start with it, was not tried: where that
      would run depends on how the server is started. RD-10 adds the
      container image and its start command, and is to decide.
      *Amended in RD-3d (ADR-0159): such a server given a bucket chooses
      Google's store and asks it, and readiness's `start` check still reads
      the scanner and email as refused until RD-5 and RD-6.*
      *Amended in RD-6d (ADR-0168): readiness's `start` check no longer
      reads email as refused for an environment with `SMTP_HOST`.*
      *Amended in RD-9a (ADR-0174): such a server without `APP_BASE_URL`
      refuses every checked change, since the same-origin check never falls
      back to `Host` in production.*
      *Amended in RD-10a (ADR-0175 Decision 5): the web image starts
      through `env -u NEXT_PHASE`, so the variable never reaches Next.js
      and the start check runs; CI starts the image with it and requires
      exit 1. A deployment that replaces the entrypoint loses that
      ("Open in RD-10").*

## Found after RD-2d — two CI jobs that failed now and then

Each failed a job for a change that did not touch the test that failed or
the pages it uses, and passed when the job was run again. Both were looked
into on 2026-11-17.

- [x] **A database test file's later client had no `DATABASE_URL`
      (`P1012`).** Seen three times, each in one of a commit's two runs:
      in `paid-submission-authorization.db.test.ts` (Phase 4C-3B-2G-1),
      `legacy-executor-orchestrated.db.test.ts` (#168) and
      `job-launch.db.test.ts` (#178). Each file makes two clients or more
      one after the other. In the two whose client is on record (#168,
      #178) it was the file's second; the first records only the message.
      Reproduced outside CI, on Ubuntu 24.04 with Prisma 5.22.0 and
      Node.js 22. Measured: every client hands its engine a copy of the
      whole environment a few milliseconds after it is made; at a
      process's first connection the engine sets `SSL_CERT_FILE` and
      `SSL_CERT_DIR` from a thread of its own; where a name was not set,
      the C library can move the environment and free the old one; a copy
      of the environment taken at that instant was seen to lack a name, or
      nearly all of them; and such processes were seen to end with `P1012`
      in the second client, or to die. That the `P1012` comes from a copy
      that lost `DATABASE_URL` is inferred: the two were not seen in the
      same round.
      In 12,000 fresh processes that made two clients one after the other
      (151 of them spoiled by a full connection limit), 3 ended with
      `P1012` in the second and 12 died; in a repetition of 6,000, none and
      6; in a reviewer's 3,000, 1 and 7. With both names set before the
      process started: none of either in 6,000, in the repetition's 6,000
      or in the reviewer's 3,000. In those rounds the process first added
      a name of its own, as a test runner does; the fault was seen without
      that too (1 `P1012` and 1 death in 3,000 rounds of another script).
      Run as 800 files of the database suite itself, the reproduction
      ended with `Channel closed` after 205 files without the two names,
      and passed all 800 with them.
      Fixed for the database suite: `vitest.integration.config.ts` sets
      both names for every file, and
      `tests/integration/first-connection.db.test.ts` holds that both are
      there and that the first connection adds no name. That this is what
      failed in CI is inferred from the same signature, not measured there.
      If `P1012` is seen again in a test's later client, the inference was
      wrong, and the next step is to give each client the tests make
      without an address its address when it is made (161 places on
      `main`). The database job ending with `Channel closed` and no failed
      test (seen once, on `main` after #172) is very likely the same
      fault, the worker's process having died.
- [ ] **Set the two names for the app's own processes.** The web app
      makes two clients in a process too (`packages/database/src/client.ts`):
      its own, and the one the readiness check asks (ADR-0153). Either may
      be built while the other makes the process's first connection, and
      each is kept for the life of the process. The app's own client is
      plain: built from a copy that lost `DATABASE_URL`, it would fail
      until a restart. The readiness client is given its address, and a
      client given its address was measured not to need the variable. The
      process can die in either case. No such failure has been seen, and
      how often the two meet in a server was not measured. Nothing in the
      repository sets the names for a server today. RD-10 adds the
      container image, where both can be set once for every process; RD-2e,
      which is to decide where an address the app's own client cannot read
      is refused, is to take it into account. The browser tests'
      development server is exposed the same way and was left as it is.
      *RD-2e (ADR-0155 Decision 2) took it into account and leaves the item
      open. Readiness makes the app's own client only once the probe's
      client has connected, when both names are there, which neither adds
      to the fault nor cures it. A damaged copy and `P1012` were since seen
      in the same round, so readiness now reads `503` of an own client in
      that state. Setting both names from the process's own code before
      any client is made was measured to remove the fault too; the image
      stays the place.*
      *Amended in RD-10a (ADR-0175 Decision 5): the web image sets both,
      to `/etc/ssl/certs/ca-certificates.crt` and `/etc/ssl/certs`, which
      its build requires to exist. The worker image runs no database
      client until part 2 gives it its code ("Open in RD-10").*
      *Amended in PT-15b2 (ADR-0247): the worker image now sets both,
      to the same store, which its build requires to exist, and holds
      a database client, beside its bundle.*
- [ ] **Find the error behind a browser test's lost press.** Seen once
      (#178, the `e2e` job of one of a commit's two runs): after pressing
      `Videos →` the first test did not find the next page's form in 30
      seconds. At most about half a second before that wait began, the
      development server had printed `Fast Refresh had to perform a full
      reload due to a runtime error`. Read in the installed Next.js
      (15.5.22): the server prints that when an open page says it is
      reloading itself after an error that reached Next.js's own boundary,
      and such a page reloads itself when the server next says a page has
      been compiled. Inferred, not seen (the failed run's screenshot could
      not be read): that the page was the Property page, that the compile
      the press started set the reload off, and that the reload dropped
      the press and left the browser where it was. What the error was is
      not known: the tests keep neither the page's errors nor its console.
      One reading, reproduced only in an imitation of the page and not
      against `next dev`, is that the press stopped the Property page
      before the last of its data had arrived. `startVideo` in
      `tests/e2e/support/video.ts` now leaves the Property page only once
      it has loaded, which removes that case there and proves none. Other
      browser tests still leave a page after only a check that something
      is visible (`tests/e2e/support/owner.ts` before `Create`, for one),
      so the same reading stays possible there.
      Should the signature return, have the browser tests keep a failed
      test's page errors, console errors and warnings, navigations and
      failed page requests in its output, with addresses cut to their
      paths. That was designed (about 420 lines in 13 files) and not
      added. The design is kept with the plan's working files, outside the
      repository, and would otherwise have to be written again.
      *Amended in PT-7b3: another signature, with a known cause. From
      2026-11-26 the last browser test lost a request in five runs, just
      after `next dev` printed `Server is approaching the used memory
      threshold, restarting`: past 80% of its heap limit, which Next.js
      sets to half the machine's memory, it restarts after answering a
      request, and a request still in flight or made during the restart
      is lost. Measured on a 16 GB machine, the size of the job's runner:
      each server bundle it reads again after a compile (the largest, a
      page's, about 8 MB; over 1,000 reads and about 2 GB a run) stays on
      its heap, about half of its live heap in one profile, the rest not
      attributed; its use reached 6,470 MB of the 6,473 MB at which it
      restarts, where it restarted once. Which of Next.js's or
      React's development objects keeps the old copies is not proven
      (inference: React's). `playwright.config.ts` now gives it a heap
      limit of 70% of the machine's memory, at most the memory less
      4 GiB and never under Next.js's half, and the `e2e` job fails,
      saying so, in any run in which it restarted. The use still grows
      with each test added; see "Open in PT-7b3".*

## Open in RD-2e — what asking the client to connect does not see

- [ ] **Decide whether `socket_timeout=0` in `DATABASE_URL` is refused.**
      Prisma reads a zero for `connection_limit`, `connect_timeout` and
      `pool_timeout` as no limit. With `socket_timeout=0` its client
      connects and then fails queries now and then: measured on a local
      connection with Prisma 5.22.0, 6, 8 and 7 raw queries of 50, and 26
      and 28 of 200 (`P2010`), and model queries with `P1008`. The
      readiness probe's client replaces that setting (ADR-0153 Decision 1)
      and the web app's own client connects, so readiness reads `ready`
      (ADR-0155 Decision 5). Refusing it would need a rule that reads the
      address as Prisma does, which ADR-0155 Decision 4 did not write. It
      belongs with the limits of the deployment's own address, in part 2
      of the production readiness plan.
- [x] **Keep a `.env` out of where the database client is generated.**
      Read in Prisma 5.22.0's source, not measured: if `prisma generate`
      runs where a `.env` exists (the repository's root,
      `packages/database` or `packages/database/prisma`), the client
      records its path and loads it into the environment when the first
      client is made, after the environment check and the start check
      have run without it; it sets only names the environment lacks. The
      repository holds `.env.example` only, and the client generated here
      records no path. RD-10, which builds the container image, is to
      build it from a tree with none of those files.
      *Done in RD-10a (ADR-0175 Decisions 3 and 4): each image's ignore
      file leaves `.env` and `.env.*` out at any depth, and the web build
      refuses to go on if any of the three places holds one.*

## Open in RD-3a — what the Google Cloud Storage adapter leaves open

- [ ] **Check what Cloud Storage answers under least privilege, at the first
      deployment.** The adapter tells a missing object from a missing bucket
      by a list (ADR-0156 Decision 2), so its account needs
      `storage.objects.list` on the bucket, beside `get`, `create` and
      `delete`. The emulator has no permissions, so these are not measured:
      what an account without the list permission is answered, whether a
      `404` for a missing object itself needs it, and how a `403` reads. The
      bucket is to keep uniform bucket-level access and public access
      prevention, and the account no `storage.buckets.*`, `setIamPolicy` or
      `iam.serviceAccounts.signBlob`. The bucket's soft-delete retention and
      object versioning are to be decided too: with either on, an object
      `deleteObject` removed is still kept, and billed, under soft delete
      until its retention lapses, under versioning until a delete naming
      that version, or a lifecycle rule, removes it. That bears on physical
      deletion after the recovery window (`docs/SecurityCompliance.md`). To
      be checked against a real bucket under the product owner's approval of
      that deployment.
      *Amended in RD-4a (ADR-0160): the worker's account needs
      `storage.objects.get`, `storage.objects.list` and
      `storage.objects.create`; its write never replaces an object. To be
      checked too: whether Google ever answers `404` for an object the
      account may not read, which the adapter calls absent once the list
      answers, and which for the worker means work done again or
      `CLEAN_MASTER_MISSING`; and what a write that loses its race is
      answered from an account without `storage.objects.delete`.*
      *Amended in RD-4b (ADR-0161): the staging sink's upload needs
      `storage.objects.create` by Google's documents; that its cancel needs
      nothing more is inferred, and to be checked with the rest.*
      *Amended in PT-2b (ADR-0196): the web account's
      `storage.objects.delete` is now used on every quarantine and upload
      rejection, not only after a lost race. PT-10's least-privilege
      accounts must grant it; without it each such original stays,
      logged as `ORIGINAL_NOT_DELETED`.*
      *Amended in PT-10a4 (ADR-0215 Decision 5): the owner decided soft
      delete 7 days (V23) and versioning off (V24); a deleted object
      stays restorable, and billed, for 7 days. The least-privilege
      check stays open.*
      *Amended in PT-10a5 (ADR-0215 Decision 11): the web account's
      custom role holds exactly `get`, `list`, `create` and `delete` on
      objects, on the bucket alone, and P6 refuses any
      `storage.buckets.*`, `setIamPolicy` or `iam.serviceAccounts.*`
      permission. What Google answers under it stays to be checked.*
- [ ] **Decide how long a put, a delete and a whole object's read may
      take.** The adapter gives them no limit (ADR-0156 Decision 3): a put
      or a delete given up leaves its caller not knowing whether it
      happened, and a read is as long as its object. A store that says
      nothing therefore holds the request that asked. gaxios could end
      each by a setting of its own; how long each may take belongs with
      the deployment's measurements, in part 2 of the production readiness
      plan.
      *Amended in RD-3b (ADR-0157 Decision 4): a streamed read's bytes are
      given no limit either. gaxios's own setting runs on after the headers
      and would end a long video partway, so a store that answers the size but
      never the headers of the bytes holds the download's request, and one
      that stalls after them holds the stream until the client leaves. A limit
      on the headers alone would be a deadline in the repository's code, put
      to the product owner first; one an HTTP agent of the adapter's own keeps
      on an idle connection was measured to work, but bypasses gaxios's choice
      of proxy, which RD-3c decides.*
      *Amended in RD-3c (ADR-0158 Decision 6): every request now goes on HTTP
      agents of the adapter's own, so such a limit would bypass nothing. None
      is set.*
      *Amended in RD-4a (ADR-0160 Decision 5): the worker's first-wins put
      and its reads' bytes are given no limit either. Part 2, which owns the
      worker's leases and concurrency, decides how long its transfers may
      take; a deadline in the repository's own code goes to the product
      owner first.*
      *Amended in RD-4b (ADR-0161 Decision 5): the staging sink's chunks are
      given no limit either; its upload's start and cancel, which move no
      bytes, are given the 3-second question limit.*
      *Amended in PT-2b (ADR-0196): a delete now also sits on the answer
      path of every upload rejection and quarantine, after the status is
      written. How long it may wait goes to the owner with the other
      deadlines.*
      *Amended in PT-14b2 (ADR-0241 Decision 5): still no limit in the
      repository's code. That the worker job's own time limit alone ends
      a stalled transfer, its item taken over after its lease, is the
      CTO's proposal, put to the product owner as Q4 on the card of
      2026-12-09 and not yet answered; the item stays open until then.*
- [x] **Prove the production build with gaxios.** gaxios imports
      `node-fetch` 3 when it first sends a request. Nothing in the web app
      loads the adapter yet; RD-3c, which wires it in, is to prove that
      `next build` and a production start send its requests, or to keep
      gaxios out of the server bundle (`serverExternalPackages`).
      *Amended in RD-3c (ADR-0158 Decision 8): RD-3d wires the adapter in,
      and proves this.*
      *Done in RD-3d (ADR-0159 Decision 7): `next build` bundles gaxios and
      node-fetch with no warning and no change to Next.js's configuration,
      the start hook's chunk holds neither, and a production build's
      requests, for the token and to the store, went to stand-ins for
      Google's names in a network namespace; a store that never answered was
      read as `STORAGE_TIMEOUT`.*
- [x] **Limit the request that fetches the store's credential.** The
      3-second limit is the list's (ADR-0156 Decision 3). RD-3c fetches a
      credential from the metadata server before the store is asked: that
      request is to carry a limit of gaxios's own too, or a credential that
      never comes holds `exists`, and readiness, unended. With both
      limited, `exists` waits at most the two together.
      *Done in RD-3c (ADR-0158 Decision 4): the token's request is given
      gaxios's own `timeout` of 3 seconds, a constant of its own. Twenty
      requests waiting on a metadata server that said nothing ended together
      at 3.0 seconds, having asked once, as `STORAGE_CREDENTIAL_UNAVAILABLE`.*
- [ ] **Keep proxy variables out of the web app's environment unless one
      is meant.** gaxios sends the store's requests through `HTTPS_PROXY`,
      `HTTP_PROXY` or their lowercase spellings when one is set,
      `HTTPS_PROXY` even to an `http` origin, unless `NO_PROXY` names the
      host or its origin exactly, or a domain it ends in written with a
      leading `.` or `*.`; a bare parent domain, a range, `*` or a host
      with its port there is ignored. A proxy's refusal reads as the
      store's own status, and a
      `DEBUG` naming the proxy agent logs the proxy's password (ADR-0156
      Decision 1). RD-3c, whose credential request would go the same way,
      is to keep its requests from an ambient proxy or refuse one at start;
      RD-10's image is to set none of them, and the deployment (part 2)
      none unless a proxy is meant.
      *Narrowed in RD-3c (ADR-0158 Decision 6): the adapter sends every
      request, to the store and for its token, on HTTP agents of its own, so
      no proxy variable, and not Node.js's own `NODE_USE_ENV_PROXY`, sends
      them through a proxy; measured with both. So a deployment that means a
      proxy cannot send storage through it. The image's part and the
      deployment's stay open for the process's other clients.*
      *Amended in RD-10a (ADR-0175 Decision 3): no image declares a proxy
      name, as `ENV` or `ARG`; the guard test reads the Dockerfiles and CI
      reads the built image's environment. The deployment's part stays
      open.*

## Open in RD-3c — what the Google Cloud Storage adapter's credential leaves open

- [ ] **Check the token at the first deployment.** Nothing here asks Google:
      not measured are the token's real lifetime and scopes on Cloud Run
      (`devstorage.read_write` or `cloud-platform`); a `401` once a token has
      ended, which the adapter answers by letting it go (ADR-0158 Decision
      5); whether a token that ends during a long upload or streamed read
      cuts it; and whether Cloud Run's resolver looks
      `metadata.google.internal` up through search domains first. Google
      advises a user-managed service account over the default one. To be
      checked under the product owner's approval of that deployment.
      *Amended in PT-10a5 (ADR-0215 Decisions 11 and 12): the web
      service's own account, `vtv-web-run`, exists, and the default
      accounts lose Editor; the service runs as it from PT-10a10. The
      token checks stay open.* *Amended in PT-10a10 (ADR-0219 Decision
      2): the service is written to run as `vtv-web-run`, and P6
      refuses another account; nothing is applied before G1.*
      *Amended in PT-11a4b: TK1 to TK3 are written to ask them at G1,
      once PT-11a5's entry and the check job run them (the account by
      name, the scopes, the resolver's `search` and `ndots`). TK2 reads
      the seconds left on the token the metadata server hands back,
      not the token's real lifetime unless the server has just made
      it, so the lifetime stays open. TK4, a `401` after a token ends
      and a transfer that outlives it, is `not-run` (B-8), so those two
      stay open too.*
- [ ] **Decide whether Google's regional or Private Service Connect endpoints
      may be sent a token.** Only `https://storage.googleapis.com` is
      (ADR-0158 Decision 2): another of Google's endpoints is sent none, and
      would answer `401`. It bears on the choice of region, the product
      owner's, and on whether data must stay in one place, which no document
      states.
- [x] **Decide whether the metadata server's `429` and `503` are asked
      again.** Google says the server routinely answers them, and advises
      asking again after a wait. A wait is a deadline in the repository's
      code, which goes to the product owner first, and nothing is asked
      again (ADR-0156). Until then a request that needs a first token during
      such an answer fails with `STORAGE_CREDENTIAL_UNAVAILABLE`; at a
      renewal, the held token is sent while it lasts (ADR-0158 Decision 3).
      *Amended in PT-13b1 (ADR-0235): answered. The product owner said
      yes to Q5 on 2026-12-09 at 01:41:47Z. With no usable token held,
      a `429` or `503` is asked again up to 3 times after gaxios's own
      waits, an option the scheduler guard names; a renewal while the
      held token lasts, the probe and every store request are asked
      once.*
- [x] **Keep `NODE_DEBUG` off in production.** Naming `https`, it makes
      Node.js write each new connection's request to Google's store, the
      token's `Authorization` header and the object's path included, to the
      process's error output (ADR-0158 Decision 6). RD-3d's start check
      decides whether to refuse it.
      *Done in RD-3d (ADR-0159 Decision 5), in the environment's schema
      rather than the start check: any non-empty `NODE_DEBUG` is refused
      where the configured `NODE_ENV` is production, for the web app and the
      worker alike. Node.js reads it once, as the process starts, so the
      start is refused before any request.*

## Open in RD-3d — what the web app's Cloud Storage leaves open

- [x] **Run the production image against Google's names redirected.**
      ADR-0159 Decision 7 measured a production build in a network
      namespace by hand, with the start hook skipped, since the start check
      refuses every production start until RD-5 and RD-6. RD-11's
      production-mode test is to run the image RD-10 builds the same way,
      with Google's two names pointed at stand-ins and a test certificate,
      and its start checked.
      *Amended in RD-6d (ADR-0168): a production start can now pass, so
      RD-11 can run with the start hook; it needs all seven SMTP settings,
      and a mail stand-in whose certificate the image trusts.*
      *Amended in RD-7c (ADR-0170): it also needs
      `FORWARDED_FOR_TRUSTED_ENTRIES`, 1 with no proxy in front.*
      *Amended in RD-10a (ADR-0175): the image exists and starts in CI
      with no network. It carries no test authority, no Google name and
      no setting; RD-11 passes them when it runs it.*
      *Amended in the unknown-failure PR (ADR-0177): a failure the app
      does not know, taken by a logged catch, leaves a
      `"component":"request"` line in the server's log; one no catch
      takes reaches only Next.js's raw output. RD-11 reads the log for
      both and treats each as a finding to explain; it may stop its
      database once to see one live.*
      *Done in RD-11a (ADR-0178): CI's `production-mode` job runs it with
      its start check, Google's two names aliases of stand-ins on a network
      with no way out, and `FORWARDED_FOR_TRUSTED_ENTRIES` 1 behind one TLS
      front that appends one entry. Reading Next.js's raw lines (ADR-0178
      Decision 10) and stopping the database are RD-11b's.*
- [x] **Give the worker the same construction rules.** RD-4 gives the
      worker Cloud Storage. It is to build Google's store only where both
      `NODE_ENV` values say production, and refuse the emulator where
      either does, as the web app's adapters do (ADR-0159 Decision 2).
      *Amended in RD-4a (ADR-0160 Decision 6): RD-4a constructs nothing for
      the worker. RD-4c is to build its view in the development pipeline,
      on the emulator alone, under these rules. Building Google's store for
      the worker is part 2's, which assembles the worker's production
      runtime and its adapters (ADR-0150 Decision 3).*
      *Amended in RD-4c (ADR-0162 Decision 2): the development pipeline
      builds the worker's view on the emulator alone. It is refused where
      either `NODE_ENV` says production, and given a bucket without an
      endpoint or an endpoint at Google's API domain, before anything is
      opened. Building Google's store only where both values say
      production stays part 2's.*
      *Done in PT-14b1 (ADR-0238 Decision 1): `createWorkerStore` builds
      Google's views at Google's origin only where a bucket is set, no
      endpoint is, and both values say production, and refuses before
      anything is built otherwise: an endpoint with
      `NonProductionAdapterError` where either value says production, as
      the web app's adapters refuse the emulator. It has no emulator or
      folder branch: the development pipeline's store stays the
      emulator's or the folder's. Nothing calls it until the production
      assembly (PT-14a3).*
- [x] **Let the development pipeline run beside the emulator.** A bucket is
      refused beside `SHARED_STORAGE_DIR` (ADR-0159 Decision 6), and the
      pipeline reads only the folder, so a development machine that keeps
      the web app's objects in the emulator cannot run the pipeline on them.
      RD-4 is to decide.
      *Decided in RD-4a (ADR-0160 Decision 6): yes, as RD-4c.*
      *Done in RD-4c (ADR-0162 Decisions 1 and 5): given the web app's
      bucket and endpoint in place of `SHARED_STORAGE_DIR`, the pipeline
      keeps its copies, Clean Masters and videos in the emulator's bucket,
      where the web app keeps its photos. It refuses both stores together.
      CI's `database` job runs the pipeline's suite on both stores.*

## Open in RD-11a — what the production-mode test leaves open

- [x] **Pin the `postgres:16` services of `database` and `e2e`.** They
      float; `production-mode` pins its own by digest (ADR-0178).
      *Both run `production-mode`'s `PG_IMAGE` by tag and digest since
      PT-6a (ADR-0179 Decision 3).*
- [x] **Decide whether the page policy gains `upgrade-insecure-requests`.**
      ADR-0174 Decision 10 left it out for an `http://localhost` run that
      cannot exist (ADR-0178 Decision 6). Not decided; nothing changed.
      *Done in PT-7c4 (ADR-0190 Decision 1): yes, in the production
      policy only; `next dev`'s is unchanged. Chromium 153 was measured
      not to upgrade `http://localhost` or `http://127.0.0.1`; a
      production build opened over plain `http` on the one other name
      measured, `app.pt7c4.test`, lost its own files, and other
      non-loopback names are expected to by inference
      (`docs/local-setup.md`).*

## Open in RD-11b — what the browser through the front leaves open

- [x] **Nodemailer can print a raw line.** Where `resolve4` and
      `resolve6` find nothing and the host has no outside IPv4
      interface, it writes `Failed to resolve IPv4 addresses with
      current network` by `console.warn`, outside `redact` (seen in the
      lab's network namespace; inferred absent on CI's networks). It
      names no value; the log report fails on it.
      *Amended in RD-11c: CI's runs on #218's merged head printed no raw
      line but Next.js's start lines; open for networks like the lab's.*
      *Amended in PT-7b2: no longer raw; a `console` `WARNING` line with
      the sentence as `text` (ADR-0186). The log report still fails on
      it, which is kept: a host with no outside interface of the
      address's family cannot reach an outside mail server (an
      inference).*
- [x] **Each upload's `original.bin` stays in the bucket**, a
      quarantined file's too (4 of 4 in the lab). Whether a quarantined
      original is kept, and for how long, is the product owner's.
      *Amended in PT-2b: answered (Q17, ADR-0194) and built (ADR-0196).
      An upload's rejected or quarantined original is deleted once its
      status is written; the production-mode spec asserts the flagged
      file's is gone and each `READY` photo's kept. `FAILED` and
      review-rejected photos' files stay ("Open in PT-2b").*
- [ ] **Nothing reads the TLS front's log.** In the lab it logged a
      `CERTIFICATE_UNKNOWN` alert from Chromium, which is not given this
      run's authority and so refuses the leaf before ignoring the error.
      The front logs only error codes; whether the job should count them
      is open.
- [ ] **The browser's report kept on its failure holds throwaway
      values.** Playwright titles a `fill` step with the value typed, so
      the report's steps carry both people's addresses and passwords
      and the code used to sign in again, and a failure on the MFA page
      can leave the key in its page snapshot. The artifact is kept only
      when the browser's own step fails, for 7 days; whether to fill
      these in a way no step names is open.

## Open in RD-11c — what the completion report leaves open

- [ ] **`docs/architecture.md` has no entry for the rate limiter and
      no row for the origin check.** Its runtime diagram (`:12-77`) and
      its status table have no entry for the limiter and
      `RateLimitCounter` (RD-7, RD-8); the origin check (RD-9a to RD-9c)
      is mentioned only in passing (`:150`); and the production-mode
      run's topology is drawn only in
      `docs/production-readiness-completion.md`. Adding them is open.

## Open in PT-6c — what the `sharp` upgrade leaves open

- [ ] **The pipeline test's "GPS" fixture holds no GPS.** libvips
      drops the `GPS: { GPSLatitudeRef: "N" }` that
      `packages/storage/src/media-pipeline.integration.test.ts` writes,
      on 0.33.5 and 0.35.5 alike, so its "strips EXIF/GPS" case proves
      GPS only through the EXIF check. The pipeline strips a real GPS
      block (measured in PT-6c's review); a fixture that carries one is
      open.

## Open in PT-6b — what the image scan leaves open

- [ ] **Verify the scanners' signatures.** The Syft and Grype pins were
      read from `ghcr.io` on 2026-11-26 by anonymous manifest `HEAD`;
      their cosign keyless signatures were not verified (no `cosign`
      here, and the sandbox proxy refuses the blob host and
      `grype.anchore.io`). A person verifies both on a workstation,
      against the identity Anchore documents, and records the date in
      ADR-0180 (Decision 1).
- [ ] **Keep the SBOM.** The job writes Syft JSON and CycloneDX 1.6 and
      keeps neither (ADR-0180 Decision 4). Keeping one with each pushed
      image belongs to part 2, with Artifact Registry.
- [ ] **Decide who may accept a critical finding.** An entry in
      `.github/scan/grype.yaml` lets a fixable critical finding pass;
      who may approve one, and how it is reviewed again, is not decided.
      A question for the product owner and the CTO (ADR-0180 Decision
      6).
- [ ] **A database outage or a stale database turns CI red.** If
      `grype.anchore.io` is down, or its newest database is older than
      Grype's 120-hour limit, every image job fails until it recovers or
      a reviewed ADR changes the policy (ADR-0180 Decision 7). There is
      no second source.
- [ ] **No timed run.** A new advisory is first seen at the next push
      to `main` or pull request; nothing scans `main` between them.
- [ ] **Decide on `high`.** The first run is recorded in ADR-0180
      ("What was measured"). Moving the gate to `high` is a later
      reviewed PR, once `postcss` 8.4.31, which `next` pins, is
      settled. It would also fail on what appear to be npm's own
      dependencies in both images (`brace-expansion`, `pacote`,
      `sigstore` and others; *inference* from the names). Removing npm
      from the images or accepting those findings are options, not
      decided.
- [ ] **Critical findings Debian will not fix.** The worker image holds
      29 critical rows the gate does not count, since none has a fix:
      three CVEs on each of FFmpeg's nine packages, one on `libtiff6`
      and one on `libxml2` (ADR-0180, "What was measured"). Whether
      they reach code the worker runs, and whether FFmpeg should come
      from elsewhere, is not assessed.
- [ ] **Bundled dependencies are invisible to the image scan.** `zod`
      is bundled into Next.js's server chunks, so only `pnpm audit
      --prod` sees it; scanning the lockfile is a later milestone, after
      `zod` 4.
      *Amended in PT-6d (`docs/api-changes-pt-6d.md`): `zod` is 4.6.7,
      and `pnpm audit --prod` no longer reports it. The lockfile is
      still not scanned, so a bundled dependency is still seen only by
      `pnpm audit --prod`.*

## Open in PT-6d — what the `zod` upgrade leaves open

- [ ] **A fraction in a number setting hides the cross-field refusals.**
      In `zod` 4 a fraction or an infinity in `SESSION_TTL_SECONDS`,
      `USER_SESSION_TTL_SECONDS` or a `WAVESPEED_POLL_*_MS` setting
      skips the cross-field checks, so their refusals are listed only
      once it is fixed (`docs/api-changes-pt-6d.md`). A check of their
      own, as `CLAMAV_PORT` has, would list them together; not decided.

## Open in the unknown-failure PR — what logging unknown failures leaves open

- [x] **Errors the app does not catch are printed raw by Next.js.** The
      55 session lookups under `apps/web/src/app`, the six
      `request.formData()` calls outside a `try`, the storage routes and
      readiness's own start reach Next.js, which prints the error with its
      message and stack, outside `redact` (ADR-0177 Decision 7). An
      `onRequestError` in `apps/web/src/instrumentation.ts` could add a
      JSON line but never remove the raw one, and must never take its
      `path`, which can hold a signed `?token=`, or its `headers`.
      *Amended in PT-7b1: the JSON line exists. `onRequestError` writes
      one `error` line, `"Next.js answered a request that failed"`, by
      the method and the route's pattern, never the path or headers
      (ADR-0185). The raw print stays, open for PT-7b2, as does any line
      for a middleware error or an error outside a request, such as an
      unhandled rejection. How Cloud Logging reads either is G1's.*
      *Amended in PT-7b2: closed for a production server, whose
      `console.error` and `console.warn` write a `console` line with the
      error's name and frames, never its message, a middleware error's
      and a rejection's included (ADR-0186; those two by reading
      `next-server.js:193-221` and `:490-491` and by unit tests, not
      measured in PT-7b2's lab). The rest: "Open in PT-7b2".*
      *Amended in PT-7b3: CI's `production-mode` job now causes one
      route handler's error in the image as built, through the sign-in
      route's `formData()` outside its `try`, and its log report
      requires both lines once each (ADR-0187); its first run is the
      pull request's CI. The six such calls are unchanged; see "Open
      in PT-7b3".*
- [x] **The logger's message, reserved keys and other URLs bypass
      `redact`.** `createLogger` writes `message` as given and lets a field
      overwrite `level`, `time` or `message`
      (`packages/observability/src/logger.ts`); `redact` scrubs only
      strings that start `http(s)://`, and keeps a URL's user and password
      when it has no query (`redact.ts`). The new line carries only
      literals, ids and filtered words, so it does not depend on them.
      *Amended in PT-7a: the reserved keys are closed. A field, `base` or
      `child` binding can no longer write `severity` (which replaces
      `level`), `level`, `message`, `time`, the other time keys,
      `httpRequest` or a `logging.googleapis.com/` key (ADR-0181). The
      message, which is still written as given, and a URL's user and
      password kept when it has no query stay open for PT-7a2.*
      *Amended in PT-7a2: the message and the user name and password are
      closed. Every logger message is a constant, held by
      `tests/observability/constant-log-messages.test.ts`, and the
      message goes through `redact` as a backstop; `redactUrl` drops a
      URL's user name and password with or without a query (ADR-0182).
      `redact` still scrubs only a string that starts `http(s)://`; that
      part moves to the next item, so this one is closed.*
- [ ] **A URL not at the start of a field string is not scrubbed, and no
      value pattern is decided.** `redact` rewrites a string only when it
      starts with `http(s)://` and parses as a URL, so a field such as
      `"Fetched https://h.test/a?sig=1"` is written whole (ADR-0182, known
      gaps). A message cannot carry one, since messages are constants. A
      string `new URL` refuses, such as `https://user:pw@[bad/a`, or one
      with a leading space, keeps its user name and password. Whether
      `redact` should also look for a URL anywhere in a string, `Bearer`,
      `key=value` or other value patterns is a redaction policy nothing
      decides yet. The guard also does not see a method called other than
      by its name: an alias, a destructured method, an element access
      (`log["error"]`), `.bind` or a method passed as a callback.
- [ ] **The lib helpers log `UNEXPECTED` for every error they do not
      know.** `apps/web/src/lib/groups.ts` and nine other helpers log a
      code alone; they could use `failureCode` and `failureName`. Their
      own catches are outside the guard.
- [x] **The worker prints its start failure raw**
      (`apps/worker/src/main.ts`).
      *Closed in PT-14a2: `main.ts` runs the start check of ADR-0237
      and the Phase 0 bootstrap is gone. Every line it writes goes
      through the logger, with a constant message and codes or names
      alone; a check that throws writes `worker start refused` and
      nothing of the error; the exit code is set, never forced.*
- [ ] **Other `console` output outside the logger is not tracked.** The
      command-line tools under `apps/ops/src/bin` and
      `apps/worker/src/development-pipeline`, the web app's start report
      (`apps/web/src/lib/startup.ts`) and
      `packages/storage/src/bin/render-disclosure-layers.ts` print values
      through `console`, outside `redact` and the guard of ADR-0182.
      Nothing decides whether they should go through the logger.
      *Amended in PT-7b2: the production web server's `console.error`
      and `console.warn` after its start go through the logger
      (ADR-0186); the tools, the start report and the worker do not.*
      *Amended in PT-9a1: `provision-subscription` prints fixed lines
      for unusable arguments, never a value: at most an unknown
      option's name shaped `^--[a-z-]+$` (ADR-0205 Decision 1, Risks);
      what its run throws is to be reduced to a code in PT-9a2. It
      stays plain `console` lines, an operator's receipt (the PT-9
      plan's call C6). The other tools are unchanged.*
      *Amended in PT-9a2: `provision-subscription`'s run errors now
      print a code alone, never a message or stack (ADR-0205 Decision
      3); its receipt stays plain `console` lines (C6). The other tools
      and the start report are unchanged.*
      *Amended in PT-14a2: the worker's start file writes through the
      logger alone (constant messages, ADR-0182); the tools, including
      the development pipeline's command, and the web app's start
      report are unchanged.*
- [ ] **No stack is logged.** Revisit only if RD-11 shows that a name and
      a code are not enough.
      *Amended in RD-11b: in the lab the run's one error line, the
      sign-in during the outage, named `RateLimiterUnavailable`, Prisma's
      `P1017` and its error's name, which was enough to tell why; CI's
      log report is the evidence, so this stays open until it runs.*
      *Amended in RD-11c: CI's run on #218's merged head (45744972828)
      logged the same one error line. No unknown failure occurred in
      either run, so whether a stack is needed is still not shown.*
      *Amended in PT-7b2: the web server's `console` line carries up to
      50 stack frames, never the message (the CTO's decision, ADR-0186);
      the `request` lines carry none, and whether they should is open.*
- [ ] **A limiter outage reads `code: UNEXPECTED`.** Prisma names `P1001`
      only when asked to connect, and the limiter's store only queries.
      Whether the store should connect first is open.
      *Amended in RD-11b: with the database stopped under a client that
      had connected, the lab's line read `P1017`
      (`PrismaClientKnownRequestError`); CI's log report is the
      evidence.*
- [ ] **Sign-up's limiter is not wrapped by `withoutLimiterText`.** Its
      line names the store's own error, not `RateLimiterUnavailable`
      (`apps/web/src/app/api/auth/register/route.ts`). Whether it should
      be wrapped like sign-in's is open.

## Open in PT-7b2 — what the console bridge leaves open

- [ ] **Other output of the web server is still raw.** `console.log`,
      `info` and `debug`, `process.stderr.write`, what Node.js itself
      writes, such as a fatal error, or for a crash before Next.js's
      handlers are installed, anything printed before `register()` runs
      and a library that kept `console.error` before it (*inference*:
      none in the measured paths) bypass the bridge (ADR-0186).
      Node.js's own warnings, `console.trace` and `console.assert` do
      reach it, as a line without text (measured).
- [ ] **A library's text is dropped unless allowlisted.** A warning an
      operator needs leaves only `method` or an error's name. Each new
      entry is a reviewed change; none is proposed.
- [ ] **The error's message is gone from production output.** Prisma's
      said why the database could not be reached. Whether an operator
      needs more is open, as is whether a frame can carry a value,
      through a function named from a computed key or a path
      (*inference*: none seen).
- [ ] **A middleware error's line names no route.** The bridge's line
      is its only line, since `onRequestError` skips the edge runtime
      (ADR-0185 Decision 4). A middleware's own `console.error` or
      `console.warn` arrives as one string the edge runtime formatted,
      so its line keeps only `method` (*inference*: by the source).
- [ ] **A frame can still carry message text shaped exactly like a
      frame.** An error whose message or name changed after the
      stack's first read, or a stack written to start with the header,
      can put other text after the header (measured by the PT-7b2
      reviews). Only lines in V8's frame grammar are kept, so such text
      passes only when it ends in a place such as `/a.js:1:2`; no
      Next.js path writing it was found (*inference*).
- [ ] **How Cloud Logging reads the `request` and `console` lines is
      unmeasured.** G1's.

## Open in PT-7b3 — what the uncaught-error step leaves open

- [ ] **The uncaught-error step relies on a gap.** "Answer one error no
      catch takes" works because the sign-in route's
      `request.formData()` is outside its `try` (ADR-0187 Decision 2).
      A change that moves it inside a catch fails the step at its `500`
      test; that change must move the step to another trigger that
      still reaches Next.js's catch and amend ADR-0187. Which trigger
      is not decided.
- [ ] **Only a route handler's error is held in the image.** A server
      component's error was measured only in PT-7b1's and PT-7b2's
      labs; a middleware's and a rejection's only by reading and unit
      tests. Whether the job should cause them too is open.
- [ ] **Find what keeps `next dev`'s re-read server bundles.** The
      browser tests' development server keeps each server bundle it
      reads again after a compile, and its heap after collection grows
      with each test: from about 0.5 GB at 15 seconds to 5.9 to 6.3 GB at
      the end, peaking at 6,483 and 6,634 MB in two runs with the new
      limit, whose restart point is 9,047 MB on a 16 GB machine. About
      five more tests at the current rate would reach it (*inference*).
      What holds the old copies is not proven (*inference*: React's
      development `console.error` wrapper). Come back to it when the peak
      heap passes about 8 GB or the `e2e` job's restart check fires.

## Open in PT-7c2 — what the report endpoint leaves open

- [ ] **The upload `PUT` still reads its whole body** before checking
      its size ("Open in RD-8"); PT-7c2 did not change it. The report
      endpoint's `readBounded` (`apps/web/src/lib/csp-report.ts`), which
      stops at a byte cap and never throws, may be reused there.
- [ ] **An edge rate rule for `/api/csp-report` belongs to PT-10.**
      ADR-0189's sampler bounds the lines without a value, not the
      requests; a limit per client address or per time window needs the
      product owner's values (proposal PT-12b, T8), so none is applied
      in the app.

## Open in RD-10 — what the container images leave open

- [ ] **Refresh the base image's digest.** The web image uses
      `node:22-trixie-slim` at an index digest, which RD-10c's worker
      image is to share (ADR-0175 Decision 2).
      Nothing tells anyone that the tag has moved; a person bumps it, at
      once for a Node.js or OpenSSL security release. Who, and how often
      otherwise, is not decided.
      *Amended in RD-10c (ADR-0176): the worker image shares the same
      digest, and the guard test requires one digest for both.*
      *Amended in PT-6b (ADR-0180 Decision 8): a fixable critical
      finding in the base layer now fails each image job's scan, and
      that is the signal to refresh the digest. Still no bot, and no
      step looks for a newer digest; who refreshes it, and how often
      otherwise, is still not decided.*
- [ ] **A deployment must not replace the web image's entrypoint.** It
      strips `NEXT_PHASE` (ADR-0175 Decision 5); a platform command
      that starts `node apps/web/server.js` directly brings back the
      start the start check does not see (ADR-0154). Part 2.
- [ ] **Choose an image scanner and an SBOM format with the
      deployment.** CI prints each image's packages and Node.js version
      and runs no scanner (ADR-0175 Decision 8).
      *Amended in PT-6b (ADR-0180): each image job writes its image's
      SBOM with Syft, as Syft JSON and as CycloneDX 1.6, and scans it
      with Grype, failing on a fixable critical finding. Still open:
      keeping the SBOM with the deployment; who may accept a critical
      finding (a product owner and CTO question, not decided here); a
      database outage or a stale database, which turns CI red; no timed
      run; the move to `high`; and the critical findings Debian will
      not fix in the worker image ("Open in PT-6b").*
- [ ] **Act on the production dependencies' advisories.** `pnpm audit
      --prod` on 2026-11-25: 22, three critical in `next` 15.5.22, high
      ones in `sharp` 0.33.5 (fixed from 0.35.5) and `zod` 3.25.76
      (fixed in 4.6.6, a major version).
      *Amended in the Next.js 15.5.28 PR: 15.5.22 → 15.5.28 and
      `images: { unoptimized: true }` fix six of `next`'s nine: the
      three critical, the high one and two moderate. `pnpm audit
      --prod` on 2026-11-25: 22 before (3 critical, 12 high, 7
      moderate), 16 after (11 high, 5 moderate). Open: `sharp` and
      `zod` as above; the `postcss` 8.4.31 that `next` pins, with its
      `nanoid` 3.3.16 and `source-map-js` 1.2.1, whose fixes (3.3.18,
      1.2.2) are patch releases inside `postcss`'s ranges; and three
      moderate `next` advisories fixed only in 15.5.29, which do not
      apply here (`docs/api-changes-next-15-5-28.md`). 15.5.29 drops
      a route handler's `Content-Length`, so a move to 15.5.29 or
      later first decides how downloads keep their length (ADR-0115
      Decision 3).*
      *Amended in PT-6c (`docs/api-changes-pt-6c.md`): `sharp` 0.35.5 and
      overrides lifting `nanoid` to 3.3.18 and `source-map-js` to 1.2.2
      take `pnpm audit --prod` from 16 (11 high, 5 moderate) to 8 (3 high,
      5 moderate). Open: `postcss` 8.4.31, which `next` pins (8.5.23 is
      past its four), `zod` (PT-6d) and `next`'s three moderates. The
      overrides can go once `next` stops pinning `postcss` 8.4.31. pnpm 11
      no longer reads `package.json`'s `pnpm` field, so a move to it must
      carry the overrides, which the lockfile records, and
      `onlyBuiltDependencies`, which becomes `allowBuilds`; without it
      pnpm 11, whose `strictDepBuilds` is on by default, refuses the
      install scripts of `esbuild` and Prisma's packages.*
      *Amended in PT-6b (ADR-0180): the image scan cannot see `zod` or
      any other dependency bundled into Next.js's server chunks, so
      `pnpm audit --prod` stays the only check on them. What the scan's
      first run finds in each image is recorded in ADR-0180's "What was
      measured" before merge.*
      *Amended in PT-6d (`docs/api-changes-pt-6d.md`): `zod` 4.6.7
      fixes GHSA-mrhx-c7xc-m3w5; `pnpm audit --prod` on 2026-11-26
      goes from 8 (3 high, 5 moderate) to 7 (2 high, 5 moderate). Open:
      `postcss` 8.4.31, which `next` pins, and `next`'s three
      moderates.*
- [x] **Decide how migrations run in production.** The web image holds
      no Prisma CLI; RD-11 applies them from the runner. Part 2.
      *Amended in RD-11a (ADR-0178): CI applies them from the runner.*
      *Amended in PT-8a (ADR-0191): CI checks that migrations are
      append-only and that the applied checksums match the committed
      files; the migration image is PT-8c's.*
      *Amended in PT-8b1 (ADR-0191 Decision 4): CI also seeds a
      database at migration 35, identity, membership, billing, Unit
      entitlement, add-on and purchase, invitation, MFA, rate-limit and
      audit tables, applies the head's migrations, and checks its rows,
      values and schema; the seed sits at the last migration, so only
      migrations from 36 on will run on seeded rows; PT-8b2 seeds the
      rest.*
      *Amended in PT-8b2 (ADR-0191 Decision 4): the seed now fills every
      table, the property, media, storyboard, generation, FX, Unit
      reservation and allocation tables included, and the coverage test
      requires it.*
      *Decided in PT-8c (ADR-0192): the migration image, run as one job
      before each deploy; the job resource is PT-10's, its first run
      G1's.*
      *Amended in PT-8d (ADR-0192 Decision 6): `production-mode` migrates
      with the image since PT-8d; the runner no longer migrates there.*
      *Amended in PT-8e (ADR-0193): the forward-fix procedure is written
      since PT-8e, in `migration-notes.md`, "Running migrations in
      production, and fixing forward"; it is a target, not in force
      until PT-10/G1 provide the job and G2 the rollout.*
      *Amended in PT-8f (ADR-0193 Decisions 6 and 7): CI rehearses the
      procedure's commands for a failed file, its fix through the
      allow-list (`packages/database/prisma/migration-replacements.txt`,
      honoured by `append-only.sh`) and a file with a `COMMIT`, on a
      throwaway database; the killed run is documented from the lab
      only. PT-8 is done in code.*
- [ ] **Record the migration production holds, so CI upgrades from it**
      (G1/G3; ADR-0191 Decision 1). Until then CI takes the checked-out
      commit's first parent as the previous release. Part 2, with G1.
- [ ] **The Cloud Run Job for migrations: its task timeout and retry
      count (T8(k)) and its order before the web revision (PT-10).**
      The image runs `migrate deploy` once per release (ADR-0192
      Decision 2); the owner sets the values, and no ADR fixes them.
      *Amended in PT-10a13: the values are V14 and V15 (ADR-0220
      Decision 4); the order is `docs/release-procedure.md`, steps 5
      to 7 (a target); G1-31 confirms V15.*
- [ ] **Branch protection names `migrate-image` if checks are listed by
      name, and whether branches must be up to date (T14).** A pull
      request shows 9 checks since PT-8c (ADR-0192 Decision 4); the
      job's Actions minutes are the owner's.
- [ ] **Decide production migrations' `lock_timeout` and
      `statement_timeout` (T8(g)).** None is set, and no ADR fixes one
      (ADR-0193, "Not decided here"). The owner sets the values.
- [ ] **Run the previous build's database tests against the new
      schema.** Each migration's "Safe with the previous build" line
      (ADR-0193 Decision 3) is a reviewer's judgment; nothing runs the
      previous build against the head's schema to enforce it.
- [ ] **Readiness does not see schema skew.** Readiness runs `SELECT 1`
      (`apps/web/src/lib/readiness.ts:59-60`), so it answers ready for a
      revision whose schema the database does not hold. Decide between a
      check of `_prisma_migrations` against the build's newest migration
      and the migration job's gate alone (ADR-0193, "Not decided here").
- [ ] **Decide how a production `resolve` or manual SQL statement is
      audited.** The procedure makes each one, and each
      `pg_terminate_backend`, a privileged action under
      `SaaSOperations.md`'s break-glass rule (explicit reason, highly
      restricted, fully audited, post-event review; ADR-0193 Decision 5);
      what records it, and where, is not decided.
- [ ] **The migration history table of `migration-notes.md` lists 7 of
      36 migrations** (`00000000000000_init` to
      `00000000000006_phase4a2a_scene_generations`). The later ones have
      notes of their own but no row.
- [ ] **Set the server's keep-alive against the load balancer's.**
      `server.js` reads `KEEP_ALIVE_TIMEOUT`; the image sets none.
      Part 2, with the deployment. *Amended in PT-10a10 (ADR-0219
      Decision 6): the web service sets it to 620000 ms (V2), and P10
      and P7 hold it; G1 measures it ("Open in PT-10a10").*
      *Amended in PT-10a11 (ADR-0219 Decision 10): the load balancer's
      two proxies keep an idle client connection 610 s (V7, V7b);
      610 s against 620 s is proved at G1 ("Open in PT-10a11").*
- [ ] **Give liveness a build revision.** It reports version `0.0.0`
      in the image; the revision is only an image label.
      *Amended in PT-7a3: liveness now answers `revision`, Cloud Run's
      `K_REVISION` when it has a revision's shape, otherwise `null`
      (ADR-0183). That names a deploy, not a build: two revisions can
      run one image, and the commit is still not reported, so this item
      stays open.*
- [ ] **Decide whether and how liveness names the build commit.** The
      simplest route, an `ARG`, is forbidden by ADR-0175 Decision 3 and
      `tests/container-images.test.ts`. Today the commit reaches the
      image only as the `org.opencontainers.image.revision` label,
      which the process cannot read. Another route, such as a setting
      given at deploy time or a file in the build context, is not
      chosen (ADR-0183 Decision 4). PT-7a3 names only the Cloud Run
      revision.
- [x] **The worker gets other Cloud Run names than `K_REVISION`.** Run
      as a Cloud Run job it gets `CLOUD_RUN_JOB` and
      `CLOUD_RUN_EXECUTION`; run as a worker pool,
      `CLOUD_RUN_WORKER_POOL` and `CLOUD_RUN_REVISION` (Cloud Run's
      container runtime contract, read on 2026-11-26). The worker has
      no liveness probe and reports neither. Decide with the worker's
      runtime which it reports, and where.
      *Done in PT-15a (ADR-0245 Decision 7, the CTO's call C-23): the
      worker reports none of them. Its runtime is one pass per run of
      a job, and Cloud Logging labels a job's lines with its execution,
      task and attempt itself.*
- [ ] **Widen `form-action` before a store signs download links.** The
      download form posts, then is sent to the signed link. Every
      adapter signs a link on the app today
      (`packages/storage/src/signing.ts`), so `form-action 'self'`
      (RD-9e) lets it through. A link on the store's own address would
      be refused after the post, so a change to store-signed links must
      widen `form-action` or change the download form.
- [x] **Give the worker image its code.** It carries the base, FFmpeg
      and the disclosure images, and its default command refuses
      (ADR-0176). Part 2 adds the code and how it runs (`tsx` or a
      bundle), the two names and `ca-certificates`, its start check,
      and the dormancy guard's amendment for launching FFmpeg.
      Composition's activation also waits on counsel's answer on
      FFmpeg's licensing (the counsel review item).
      *Amended in PT-15a (ADR-0245): the guards' amendment for
      launching FFmpeg is in. The pass builds the one process runner,
      wrapped so only `/usr/bin/ffmpeg` and `/usr/bin/ffprobe` launch,
      and each guard admits it by name for that call or `.runOnce(`.
      The start check is PT-14's; the code in the image and how it
      runs stay PT-15b1's and PT-15b2's.*
      *Amended in PT-15b1 (ADR-0246): the code is one esbuild bundle,
      made and checked in the Dockerfile's `bundle` stage with the
      client's folder beside it in `/out`; the image is unchanged.
      Copying `/out` into the runtime stage, the two names,
      `ca-certificates` and the entrypoint stay PT-15b2's.*
      *Amended in PT-15b2 (ADR-0247): done. The runtime stage copies
      `/out` to `/app`, installs `ca-certificates`, sets the two names
      and `NODE_ENV`, and runs the bundle as its entrypoint; CI runs it
      offline to the start check's refusal. Composition's activation
      still waits on counsel's answer on FFmpeg's licensing, which the
      counsel review item holds.*

## Open in RD-9 — what the origin check and the headers leave open

- [x] **Redirects built from `request.url` name the server's bind
      address behind a proxy**: `next start` builds it on
      `localhost:<port>` (`resolve-routes.js:103-105`), and 88 lines in
      route files use it (RD-9a). RD-10 or RD-11 is to measure and fix it; RD-11
      must reach the image by a host name other than `localhost`, or the
      test cannot see it. Under RD-9e's `form-action 'self'` the symptom
      becomes a CSP refusal.
      *Amended in RD-9e (ADR-0174): every page sends `form-action 'self'`
      since RD-9e, so such a redirect is now refused by the browser.*
      *Done in RD-10b (ADR-0175 Decision 7): measured on the image in
      RD-10a, the logout redirect named `0.0.0.0:3000` whatever `Host`
      said. Route handlers now answer a path, built by one helper that
      refuses a path starting `//`; a guard test holds that no route file
      passes `request.url` to a redirect, and CI asks the image through
      another host name.*
- [ ] **A browser that sends no `Origin` on a form post cannot sign
      in.** No supported-browser statement exists; the refusal log
      (`NO_ORIGIN`) will show whether it happens.
- [ ] **HSTS without `includeSubDomains` or `preload`** until the
      public domain is chosen; its `max-age` is an operations decision
      then (RD-9d, ADR-0174 Decision 12).
      *Amended in PT-7c4: the rule is written in ADR-0190 Decision 3
      (`includeSubDomains` once T2 names the host, at once on a
      dedicated host, on the apex only with the product owner's yes;
      `preload` only on their domain-wide yes; `max-age` a year until
      then), and a test pins the grammar, refusing `max-age=0`. Open for
      T2, as PT-7c5.*
- [x] **RD-10's image build must run `next build` with `NODE_ENV` unset
      or `production`**, or production sends no HSTS: `next build` only
      defaults it (ADR-0174 Decision 8).
      *Done in RD-10a (ADR-0175 Decision 4): the image runs `next build`
      under `env -u NODE_ENV`, the guard test requires it, and CI requires
      HSTS on the image's liveness answer.*
- [x] **The production CSP is not proved in a browser before RD-11**:
      the browser test runs `next dev`, whose policy adds `'unsafe-eval'`
      and `ws: wss:`; RD-11 runs the same violation guard
      (`tests/e2e/support/csp-guard.ts`) against the production build
      (RD-9e, ADR-0174 Decision 10).
      *Done in RD-11b (ADR-0178): the `production-mode` job's Chromium
      runs the whole sign-up-to-storage spec on the image under the
      guard; the sign-in page sends the production literal with its
      nonce on every script. A 404 is asked outside the browser (below).
      Measured on a production build behind the front in the lab; on
      the image, CI's first run is the first.*
- [x] **No CSP violation report endpoint**: it would be a new
      unauthenticated `POST`; reconsider with part 2's observability.
      A refusal in a customer's browser is seen by no one until then.
      *Amended in PT-7c2 (ADR-0189): the endpoint exists,
      `POST /api/csp-report`, logging only categories of reports from
      `APP_BASE_URL`'s own pages. Nothing reports to it until PT-7c3 adds
      the policies' report directives, so refusals are still seen by no
      one until then.*
      *Amended in PT-7c3: done. Both page policies report to the
      endpoint (`report-uri` and `report-to csp`, with
      `Reporting-Endpoints` on every page), and its line names the page
      by route pattern. Over plain `http` Chromium registers no
      `Reporting-Endpoints`, and a policy naming `report-to` then sends
      nothing, not even by `report-uri`, so `next dev` pages report
      nothing (`docs/api-changes-pt-7c3.md`).*
- [ ] **`style-src` allows `'unsafe-inline'`** for Next.js's own
      fallback pages, which render an inline `<style>` without a nonce;
      tighten when Next.js nonces them.
      *Amended in PT-7c1 (ADR-0188): the prerendered 404 is not why it
      stays. The 404 now renders per request and its scripts carry the
      nonce, but its markup is Next.js's error fallback
      (`http-access-fallback/error-fallback.js`), whose `<style>` and
      `style` attributes still carry none (measured from `next start`).
      That fallback is why it stays.*
- [x] **The prerendered `/_not-found` carries no nonce**, so from
      `next start` an unknown address's scripts are refused and only its
      static text shows (measured in RD-9e); `next dev` renders it per
      request, with the nonce. `/favicon.ico`, which the app does not
      have, and an unknown `/_next/<path>` outside `/_next/static` get
      the same page with no page policy at all, since the middleware
      does not run there (measured from `next start` in RD-9e).
      *Amended in RD-11b: measured again on a production build behind
      the front: `/no-such-page` sends the production policy and 11
      scripts, none with its nonce, so Chromium refuses them, as RD-9e
      measured. The spec asks it outside the browser and records the
      count.*
      *Amended in PT-7c1 (ADR-0188): the 404 half is done. The root
      layout exports `dynamic = "force-dynamic"`, so `/_not-found` is
      rendered per request: measured from `next start`, 9 of 9 scripts
      carry the nonce (11, none, before). CI's `web-image` probe and the
      `production-mode` spec, which opens the page in Chromium under the
      guard, hold it. Each 404 now costs a render, left to part 2's edge
      limit ("Open in RD-8"). The `/favicon.ico` and `/_next` half
      follows in the next note.*
      *Done in PT-7c1 (ADR-0188 Decision 4): a production build sends
      the API policy on `/_next/:path*` and `/favicon.ico`, which the
      middleware skips, the bare `/_next` included; measured from
      `next start`, `/_next`, `/_next/nothing`, `/favicon.ico` and a
      real chunk each answer with exactly that one policy. `next dev` is
      unchanged. CI's `web-image` probe holds it.*
- [ ] **The Pages-router default `/500` is prerendered with no
      nonce.** `next build` still writes
      `.next/server/pages/500.html`, measured in PT-7c1 with 9
      `<script>` tags and none nonced. Next.js 15.5.28 serves it for a
      `500` that reaches its `renderError` without an app result (read
      from `base-server.js`; not reproduced). The middleware sends the
      page policy with a fresh nonce on that answer, so the browser
      would refuse its scripts, as it did the old 404's. Found in
      PT-7c1's review; it predates PT-7c1 (ADR-0188, "Consequences and
      known gaps").
- [ ] **A third-party script, frame or connection** (Stripe.js when
      billing goes live, analytics, chat, web fonts) needs a reviewed
      change to the page policy in `apps/web/src/lib/security-headers.ts`.

## Open in PT-1 — what the plan gate leaves open

- [ ] **Build the +50 GB block with the billing plan (Q11).** The
      product owner took it out of the launch gates and moved it to the
      billing plan on 2026-11-27 (ADR-0194 Decision 6), so uploads are
      to open without it and an organization at 100% is to free space
      only by deleting (PT-3c). `UXFlow.md`'s "a billing user must
      purchase capacity" waits for it.
      *Amended in PT-3c: deleting is built (ADR-0202).*
- [ ] **A contract's end, lapse or suspension does not stop uploads**
      (Q2: not handled now; the billing plan decides).
      `Organization.status` `SUSPENDED` is still enforced nowhere. Once
      decided, the completion check (ADR-0194 Decision 1) is the
      backstop for links signed before the end.
- [ ] **Name the releases production must not roll back past** in
      PT-10's release procedure and G2's rollout: PT-1 (an earlier build
      lets an organization with no plan upload), and PT-2c, PT-3b1 and
      PT-3b2 when they merge.
      *Amended in PT-2c2: PT-2c has merged. The release not to roll back
      past is PT-2c2's: an earlier build lets one upload link write many
      times, more than declared, and after a refusal (ADR-0197, Risks).
      PT-2c1 alone changes no behaviour.*
      *Amended in PT-3b1: add PT-3b1 once it merges. An earlier build
      issues upload links and retries a `FAILED` photo past the storage
      cap (ADR-0200, Risks). PT-3b2 is still to come.*
      *Amended in PT-3b2: add PT-3b2 once it merges. An earlier build
      completes photos past the storage cap, by a multiple of it
      (ADR-0201, Risks).*
      *Amended in PT-3c: add PT-3c once it merges (the CTO confirmed).
      An earlier build has no customer deletion, so an organization at
      100% cannot free space (ADR-0202, Risks).*
      *Amended in PT-4: PT-4 is not added for now. Production builds no
      start (ADR-0111), so no production build has a start to lose the
      block. Whether the production start (G5) names PT-4 is open;
      an earlier build starts videos past the cap (ADR-0203).*
      *Amended in PT-9e: add PT-9e once it merges. An earlier build
      sells additional Units in production (ADR-0210, Consequences).*
      *Amended in PT-2d: add PT-2d once it merges. An earlier build
      keeps the original of each photo whose processing fails,
      uncounted, the bound Owner call 2(b) closed (ADR-0211, Risks).*
      *Amended in PT-10a13: `docs/release-procedure.md` (a target, not
      in force until G1) names the floor: no release or roll-back
      older than PT-2d's merge, `4c218694`, the latest of these. G2's
      rollout is still to name it.*

## Open in PT-2a — what the stored sizes leave open

- [ ] **A photo the previous build handles during a rollout misses
      sizes.** One whose link that build signed has no declared size, so
      once PT-3a counts it counts nothing while in progress. One that
      build completes to `READY`, whichever build signed its link,
      keeps NULL original and thumbnail sizes for good: it counts its
      normalized size only, an undercount like Q12's (ADR-0195
      Decision 3). One that build leaves `FAILED` gets both sizes if
      the new build completes it again; until then it counts as a
      `FAILED` row does, which PT-3a decides. There is no
      production data yet, so this matters only if a rollout of PT-2a
      overlaps open uploads; PT-10's release procedure and G2's rollout
      are to say how they handle both cases.
      *Amended in PT-3a: a `FAILED` row counts 0 (ADR-0198 Decision 5),
      and an in-progress row with no declared size counts 0.*
      *Amended in PT-10a13: the release procedure says the case
      cannot arise while the floor holds: the first release comes after
      PT-2a over no data. G2's rollout states its own handling.*

## Open in PT-2b — what deleting refused originals leaves open

- [ ] **An original whose delete failed stays, still named by its
      row's `storageKey`, but uncounted and unused.** The photo is still
      answered `REJECTED` or `QUARANTINED`; one `ERROR` line gives the code
      `ORIGINAL_NOT_DELETED` and the asset's id, and the audit entry says
      `originalDeleted: false` (ADR-0196 Decision 2). An operator
      reconciliation command in the data-lifecycle plan is to find these
      by walking the `REJECTED` and `QUARANTINED` rows and deleting each
      whose `storageKey` object is still stored; none exists yet. The
      audit filter `originalDeleted: false` alone misses a refusal that a
      crash stopped after its status write and before the delete, which
      leaves no audit entry and no log line (ADR-0196 Decision 3).
      *Amended in PT-3b2: a photo refused at `READY` for space
      (ADR-0201) may leave its normalized copy or thumbnail the same
      way, logged as `DERIVATIVE_NOT_DELETED` with the asset's id. No
      row names those keys; they follow from the id and the variant,
      so the same command is to look for them under each `REJECTED`
      row with no thumbnail key.*
      *Amended in PT-2d: a photo whose image could not be processed
      leaves its original the same way (ADR-0211 Decision 2), logged
      "A failed photo's original could not be deleted" with the same
      code and audited `originalDeleted: false`. The command is to walk
      `FAILED` rows whose reason is "Image could not be processed"
      too; their completion is refused, and a retry deletes the
      leftover before it signs.*
- [x] **A `FAILED` photo's original stays, not counted** (Q7), until
      Owner call 2(b) is answered. One photo's retries overwrite its own
      `original.bin`, while each new `FAILED` photo adds one of up to
      25 MiB, bounded only by the per-account `UPLOAD` limit
      (ADR-0196 Decision 4).
      *Amended in PT-2c2: a retry deletes the original before it signs,
      and the new link writes it create-only (ADR-0197 Decision 4); still
      one original per photo.*
      *Amended in PT-3a: the usage read counts it 0 (ADR-0198
      Decision 5).*
      *Amended in PT-9c2: Owner call 2(b) was answered yes on
      2026-12-02 (ADR-0207): the original is deleted when image
      processing fails and kept after a scanner outage, neither
      counted. PT-2d builds it, with its own ADR; open until then.*
      *Amended in PT-2d: built (ADR-0211). The original is deleted once
      `FAILED` is written for a photo whose image could not be
      processed; the photo is completed again only after a retry's new
      link takes its file. After a scanner outage it is kept, and the
      bound above applies to that case only. Neither counts.*
- [x] **A photo rejected in analysis review keeps every file**, until
      Owner call 2(a) is answered (the CTO's decision 4). If the owner
      says Q17 covers it, deleting its files is a PR of its own.
      *Amended in PT-3a: the usage read counts it as `READY`, told apart
      from an upload's refusal by its `thumbnailKey` (ADR-0198
      Decision 5). That branch goes if the owner says Q17 covers it.*
      *Amended in PT-9c2: Owner call 2(a) was answered no on 2026-12-02
      (ADR-0207): such a photo is not rejected under Q7 and Q17, and
      its files are kept and counted until the customer deletes it, as
      built. The branch stays; nothing changes.*

## Open in PT-2c1 — what the create-only write leaves open

- [ ] **Check that the real bucket refuses a second create-only write
      with `412`, at the first deployment (PT-11).** The emulator refuses
      the same request from the worker, and one of eight racing writers
      wins there (`google-cloud-storage-worker.gcs.test.ts`); the web
      view's own emulator test runs in CI's `test:gcs`. Whether Google
      checks `ifGenerationMatch=0` on a media upload the same way is
      read from its documents, not measured. Once PT-2c2 routes the
      storage `PUT` through this write, a store that ignored the
      precondition would let a second `PUT` replace the bytes a
      completion read. The adapter also reads any `412` as an object
      already stored, though Google's documents name another cause, an
      organization's policy (ADR-0160): such a `412` would make the `PUT`
      answer `409` and store nothing, and the completion would then find
      no original. That fails closed, but the same check is to cover it.
      To be checked under the product owner's approval of that
      deployment.
      *Amended in PT-2c2: the storage `PUT` now writes through it
      (ADR-0197), so PT-11's item reads: the real bucket refuses a
      second `PUT` (`412`).*

## Open in PT-2c2 — what one link, one write leaves open

- [ ] **An original re-created after its photo was refused.** A `PUT`
      that passed the waiting-row check can land after a completion
      made the photo `REJECTED` or `QUARANTINED` and deleted its
      original, re-creating one object, no larger than the declared
      size, that nothing counts (ADR-0197 Decision 6; it needs the
      `PUT`'s gap to span a whole completion, inferred). The row's
      `storageKey` names the object, so the data-lifecycle plan's
      operator reconciliation, the command PT-2b's leftover needs
      ("Open in PT-2b"), is to find and delete these too; none exists
      yet. The same gap can store an original under a photo whose
      deletion was requested (inferred); that one goes with the photo's
      other files when physical deletion is built.
- [ ] **A different original kept under a `READY` row** (inferred). A
      completion that read one original can win its CAS after a retry
      deleted it and the retry's new link stored another. The row is
      processed from, and counts, the first; `original.bin` holds the
      second, no larger than the declared size (ADR-0197 Decision 4).
      It needs the customer's own retry and completion at once. The same
      reconciliation is to cover it, or to record why it may stay.

## Open in PT-3a — what the usage figure leaves open

- [x] **Measure the usage read on a large organization** (PT-3a2):
      seed one, record `EXPLAIN (ANALYZE, BUFFERS)` and the time, and
      add an index only if the plan needs one, with its own ADR. PT-3b1
      reads the figure under the organization's lock, so its time is
      how long that organization's uploads wait (ADR-0198, Risks).
      *Amended in PT-3a2: done (ADR-0199, migration 37). Table reads
      dominated the photo part; `media_assets_usage_idx` lets it read
      the index alone. Through Prisma the read took 239 to 288 ms once
      planned generically, 122 to 162 ms with the index; the plans and
      times are in `migration-notes.md`, "PT-3a2".*
- [x] **Test the review-rejection cycle** (PT-3b1): upload near the
      cap, reject the photo in analysis review, then the next upload is
      refused (the CTO's decision 4). It needs the refusal PT-3b1
      builds (ADR-0198, Not decided here).
      *Amended in PT-3b1: done in
      `tests/integration/storage-admission.db.test.ts`, on PostgreSQL,
      through the repository's capped write and the review
      transaction's own write (ADR-0200 Decision 7).*

## Open in PT-3a2 — what the usage read's measurement leaves open

- [ ] **The video part of the usage read** costs as much as the photo
      part with the index, or more: on the PT-3a2 seed, 85 to 111 ms
      warm and up to 355 ms cold. On the custom plan it scans
      `generation_jobs` and `generation_deliverable_compositions`
      sequentially; on the generic plan it probes
      `generation_jobs_videoProjectId_idx` and the compositions'
      `deliverableVersionId` key once per project (9,900 loops each).
      Both sort 19,800 rows and spill 3,368 kB to disk at the default
      `work_mem` of 4 MB. PT-3b1 reads it under the organization's
      lock. Whether to index it or reshape it is open; ADR-0198's
      statement stays as it is until then (ADR-0199, Not decided here).
- [ ] **No bound on the read's time or on PT-3b1's lock wait** is set.
      A value would be the owner's, from measured production evidence.
      *Amended in PT-3b1: still none, and no pool size or transaction
      limit is set (ADR-0200 Decision 6). Twenty links at once on the
      PT-3a2 seed, warm, all wrote, the last after 3.1 s, inside
      Prisma's defaults (inferred: 2 s for a connection, 5 s per
      transaction); were every read as slow as the first after a cold
      start, they would not be (inferred). The nearer limit is the
      connection wait, about 1.6 s against 2 s at this host's default
      pool of 9, which shrinks on a host with fewer CPUs (inferred).
      Figures in `migration-notes.md`, "PT-3b1".*
- [ ] **The older index `(organizationId, propertyId, status)`** on
      `media_assets` is now a prefix of `media_assets_usage_idx` and
      adds a cost to every photo write. Whether to drop it is open;
      dropping it is a later, forward migration (ADR-0193; ADR-0199,
      Not decided here).

## Open in PT-3b1 — what the locked admission leaves open

- [x] **Admit the rest of the upload under the lock** (PT-3b2):
      completing a `FAILED` photo, by the larger of its declared size
      and its bytes (CTO call C7); the photo's final size at `READY`
      (the CTO's decision 3); and the completion's backstop for an
      original larger than declared (CTO call C6). Until then each can
      take usage past the cap (ADR-0200, Not decided here).
      *Amended in PT-3b2: done (ADR-0201). The backstop runs before the
      first write; a `FAILED` completion is admitted by its declared
      size, or its bytes where it has none; the `READY` write is
      admitted at the final size with the photo's own row left out of
      the sum by its id, and a photo past the cap is `REJECTED` with no
      thumbnail key, its files deleted.*
- [ ] **The Property's 20 places are still counted outside the lock**
      (ADR-0165): two links raced at 19 photos can both pass. The plan
      left closing it optional; PT-3b1 does not.
- [x] **A `FAILED` photo from before PT-2a is admitted by 25 MiB**, the
      largest file accepted, as it has no declared size (ADR-0200
      Decision 3). The plan named no figure for it; there is no
      production data yet, so this is development data and a rollout's
      length. The CTO confirmed the bound when PT-3b1 merged. The 25 MiB is
      checked, not held: the retried row still counts 0 while in
      progress, its declared size NULL (ADR-0198 Decision 1), so the
      admission (25 MiB) and the count (0) differ until it is `READY`.
- [ ] **Whether Q10 covers what a refusal tells.** A member with
      `asset.upload` is shown no figure, but a refusal says the space
      left is below the size declared, so near the cap a few requests
      can narrow it down (inferred; ADR-0200 Decision 4). The owner
      says whether Q10 is meant to prevent that; nothing changes until
      then.

## Open in PT-3b2 — what the completion's admission leaves open

- [ ] **The usage read's added filter is not measured.** The `READY`
      admission leaves the photo's own row out by its id (ADR-0201
      Decision 3). Its cost on PT-3a2's large organization, and the
      wait of many completions at once now that each takes the lock,
      were not measured; with no photo left out the statement is
      unchanged, byte for byte. Any bound on the wait stays the
      owner's ("Open in PT-3a2").
- [ ] **The panel's Retry after a refused `FAILED` completion** asks
      for a new link and sends the kept file again, rather than
      checking the stored bytes again (ADR-0201, Not decided here).
      Either works; a change is a panel PR of its own.
- [x] **Who reads a photo's refusal for space.** Its reason, "The
      processed photo would take the organization past its storage
      limit, so it was not kept.", is the photo's `failureReason`, shown
      on the Property page to every member with `property.view` there
      (`VIEWER` by default; `BILLING` only if granted it), wider than
      C14's Full-notice audience. No figure is in it. The CTO kept it
      as is when PT-3b2 merged (ADR-0201, Consequences).

## Open in PT-3c — what deletion leaves open

- [x] **Owner call 1: launch deletion with four departures from
      ADR-0052 Decision 17** (ADR-0202): no customer restore; a deleted
      Property neither previewed nor downloaded from its pages (the
      download route still signs a link to its delivered video); deleted
      bytes kept, uncounted, beyond 30 days; a video freed only with its
      Property. The CTO proposes to accept all four for launch. Needed
      before G3; a no makes the trash lifecycle a launch gate.
      *Amended in PT-9c2: answered yes on 2026-12-02 (ADR-0207): launch
      takes all four, and the trash lifecycle, which brings restore,
      trash preview, project deletion and physical deletion, is not a
      launch gate.*
- [ ] **The restore's quota position** (K5): when the 30-day restore is
      built, it either refuses at 100% or admits under the
      organization's lock, as an upload is. The owner decides which
      then.
- [ ] **The confirm steps say "It cannot be restored."** They change
      when restore is built.
- [ ] **"Delete photos to free space."** The `STORAGE_FULL` refusal
      keeps its PT-3b1 text (ADR-0200 left the sentence until deletion
      existed). Whether to add it is decided with PT-5c's notices.
      *Amended in PT-5c: not decided there; it goes with "The blocked
      panel's sentence" (Open in PT-5c).*
- [ ] **A photo under a deleted Property is still deleted again.** A
      direct `POST /api/assets/{id}/delete` for one answers
      `photo-deleted` and writes another `asset.deletion_requested`
      entry, since `requireReachableAsset` does not read the Property's
      status; the Property's route answers a deleted Property as not
      found. Whether such a photo answers as gone is undecided; the
      domain rule is unchanged (ADR-0202, Not decided here).
- [ ] **A cold-server flake in `assign-a-property.spec.ts`.** In PT-3c's
      local runs and its review, the spec failed twice in all on a
      cold development server, once at "Save assignment" and once at
      "The group was created.", after a "Fast Refresh had to perform a
      full reload" line, and passed on rerun. Later runs, each on a
      fresh server, passed 6 of 6 on `main` and 3 of 3 on PT-3c; it was
      not reproduced on `main`. The signature matches the known
      development-server reload flake already recorded here. If CI
      shows it, investigate there; retries stay 0.

## Open in PT-3c2 — what one-commit deletion leaves open

- [ ] **A photo linked while its Property's deletion saves stays
      unmarked.** The link reads the Property standing, then writes the
      photo's row; a deletion committing between the two leaves a
      `PENDING_UPLOAD` row under a `DELETED` Property, not asked to be
      deleted, as before PT-3c2. It counts nothing (CTO call C8) and its
      `PUT` is refused (`tests/api/storage-routes.test.ts`). Closing it
      means the link holding or rechecking the Property's row; not
      decided here.

## Open in PT-4 — what the start's storage block leaves open

- [ ] **Whether ADR-0053 Decision 4's 100% block applies to a paid
      regeneration and to a charged disclosure or logo recomposition**
      (the critique's T10 and K3; ADR-0194 Decision 7). The owner's Q16
      covers only videos already admitted. `admitUserRegeneration`
      (`orchestration-repositories.ts`) has no caller outside its
      repository, and no charged recomposition is built. Each takes a
      position when it is built; ADR-0203 blocks only
      `GenerationStartService`.

## Open in PT-5a — what the usage figure on the Units page leaves open

- [ ] **Japanese copy for the storage texts** (CTO call C17). The
      uploads', the start's and the figure's texts are English, like
      the rest of the UI; `docs/UXFlow.md` ("Accessibility and
      localization") asks for Japanese-first copy from message
      catalogs, which do not exist yet. Not decided here (ADR-0204).
- [ ] **The figure reads "0.0 GB" and "0%" below 0.1 GB and 1%**
      (ADR-0204 Decision 3): usage is cut, never rounded up, so that
      100% means full. Whether a small usage should read in MB is
      open; no owner rule covers it.

## Open in PT-5c — what the storage notices leave open

- [ ] **Email the storage notices** (Q9: in-app first, email later).
      Nothing mails a notice; the pages compute it on each render.
      Mailing needs a trigger, which a scheduler would be (ADR-0054
      Decision 7), or a send at the write that crosses a level.
- [ ] **Enterprise per-contract caps** (Q15: 500 GB fixed for now). The
      cap is the catalog's per plan; a contract's own cap has no field.
- [ ] **The dashboard reads usage once per organization card** for a
      member a notice can reach, on every render. A
      member of many organizations pays one read each, and
      `authorizeOrganization` runs again per card; no cache is built,
      as the notice is computed on each render (Q9). A failed usage
      read, or a plan missing from the catalog, fails the whole
      dashboard, and the Property page, as on the Units page; whether
      to show no notice instead is open.
- [ ] **The blocked panel's sentence.** It reuses the server's refusal
      word for word, so at 100% it speaks of "this photo" before any
      is chosen; whether it takes a sentence of its own is a copy call,
      together with "Delete photos to free space." (Open in PT-3c).

## Open in PT-9a1 — what the ops command's argument checks leave open

- [ ] **The two other operator commands still print `parseArgs`'s own
      message**, which quotes the argument it could not read:
      `cancel-unit-purchase` and `export-unit-purchases`
      (`apps/ops/src/cancel-unit-purchase.ts`,
      `apps/ops/src/export-unit-purchases.ts`). They stay
      development-only (the PT-9 plan's call C1); if either gets a
      production job, it takes ADR-0205 Decision 1's refusals first.
      *Amended in PT-9c2: neither gets one at launch: the purchase page
      is to close in production until generation exists, with no
      break-glass fallback (Q7, ADR-0207; "Open in PT-9c2").*
- [ ] **Invisible characters outside the refused set pass**, such as
      U+200B and U+FEFF, and U+061C, a bidirectional mark the CTO's
      list does not name (ADR-0205, Risks). None starts a log line.
      Whether to refuse them, or every Unicode format character, is
      the CTO's call.
- [ ] **An unknown option made of lower-case words and `-` is named**
      in the refusal (ADR-0205, Risks), so a secret of that shape given
      as an option would be printed.
- [ ] **Some pasted credentials pass the patterns** (ADR-0205, Risks),
      for example a user part's password with an unencoded `/` or a
      space, a listed key with a space before `=` (`password = x`), and
      a key the list does not name (`db_password=x`). Such a value is
      accepted, printed in the receipt from `--contract` or
      `--operator`, and stored in the audit entry from `--contract`,
      `--operator` or `--reason`. Widening the patterns further, or
      accepting the gap, is the CTO's call.

## Open in PT-9a2 — what the ops command's run outcome leaves open

- [ ] **The start check reads `NODE_ENV` as exactly `production`.**
      The web app refuses any other spelling outright (its schema takes
      `development`, `test` or `production`); the ops command reads no
      schema, so a job with `NODE_ENV=Production` skips the five-name
      check (ADR-0205 Decision 4 keeps the web app's gate). Whether the
      ops command refuses an unknown `NODE_ENV` too is the CTO's call.
- [ ] **A code is printed only if it is shaped `[A-Za-z0-9_]{1,64}`.**
      ADR-0205 Decision 3 names `errorCode` and `.code` without a
      shape; PT-9a2 passes over any other value, so it cannot carry an
      address. The CTO may confirm or drop the shape.
- [ ] **"Before a result" is read as the run that threw.** ADR-0205
      Decision 3 makes a disconnect that fails before a result exit 3.
      The command prints its result before it lets the client go, so
      that case arises only after a "Not completed" line, which PT-9a2
      treats as the result: exit 3, with the disconnect line after it.
      The CTO may confirm that reading.
- [x] **A run or a disconnect that never returns holds the job.** The
      command sets no deadline of its own; the job's limit is PT-10's
      and G1's, and its value is the owner's.
      *Amended in PT-9c2: the owner's value is a task timeout of 300
      seconds, confirmed by G1's measurement (Q9, ADR-0207). PT-10
      encodes it ("Open in PT-9b", "PT-10 and G1 prove the run
      model").*

## Open in PT-9b — what the ops image leaves open

- [ ] **Branch protection names `ops-image` if checks are listed by
      name (T14).** A pull request shows 10 checks since PT-9b
      (ADR-0206 Decision 3); naming it is the owner's action after the
      merge, and its Actions minutes are accepted (the CTO's call C-9).
- [x] **Who may run the ops job, and on what terms: the owner's Q1.**
      Who, whether the run permission is standing until PT-22a or
      granted per run with an expiry, and whether the residual risk is
      accepted if the platform cannot limit a run to its arguments
      (ADR-0206 Decision 4). Open; it blocks G3, not PT-9.
      *Amended in PT-9c2: answered on 2026-12-02 (ADR-0207): the owner
      and at most one named delegate, each with a personal cloud
      identity and 2-step verification; standing, for those two only,
      until PT-22a; the residual risk accepted only with those two and
      the narrowed role, otherwise G3 waits.
      `docs/operator-procedures.md` states it.*
- [x] **The ops job's retry count and timeout: the owner's Q9** (the
      Q10 of ADR-0206 Decision 4's quoted line, numbered Q9 in the
      decisions' question table and as sent; T8(k)). The CTO's
      default is no retry and 300 seconds, confirmed by G1's
      measurement. Open; PT-10 encodes the answer.
      *Amended in PT-9c2: answered on 2026-12-02 (ADR-0207): retries 0
      and a task timeout of 300 seconds, confirmed by G1's measurement.
      Encoding and confirming them is the next item's.*
      *Amended in PT-10a12 (ADR-0220 Decision 4): encoded as V12 and V13;
      G1 confirms them.*
- [ ] **PT-10 and G1 prove the run model before G3** (the CTO's call
      C-10): a policy test for each line of ADR-0206 Decision 4, the
      arguments-only one included; the platform's execution record of
      a refused run holding the principal, the arguments and the exit
      code, kept 7 years (call C-7); and an audit mechanism for any
      break-glass SQL.
      *Amended in PT-9c1: the database grants are proved in CI, not
      in production: `production-mode` runs the image as a role of
      the run alone holding exactly
      `infra/database/provision-subscription-grants.sql`, which PT-10
      applies to its own role, to a first write, a replay and a
      conflict. The other lines stay PT-10's and G1's.*
      *Amended in PT-9c2: with the owner's answers (ADR-0207), the
      policy tests also cover run permission for the owner and at most
      one delegate (Q1), and retries 0 and a 300-second timeout, which
      G1 confirms (Q9). These are the preconditions of
      `docs/operator-procedures.md`.*
      *Amended in PT-10a7 (ADR-0217): the record and the break-glass
      audit mechanism are in code: a bucket kept 7 years in the
      region, its sink, Data Access audit logs of Secret Manager and
      Cloud SQL, and pgaudit on, recording nothing. G1 sets pgaudit on
      the break-glass role and proves each filter; the jobs and their
      policy tests stay PT-10a12's.*
      *Amended in PT-10a12 (ADR-0220): both jobs are in code, each as its own
      account with no stored arguments and no execution token, and the owner's
      retries 0 and task timeouts, 300 s for the ops job and 1800 s for the
      migrate job, are V12 to V15; G1 confirms them. The runner role, its
      bindings, P8's test per line of ADR-0206 Decision 4 and the runners' log
      access are PT-10a12b's.*
      *Amended in PT-10a12b (ADR-0220, "Built in PT-10a12b"): the run
      permission and P8 are in code, a failing case for each line of ADR-0206
      Decision 4: one or two runners, each `user:`; the runner role's `run.`
      permissions alone, with no update, delete or policy, and the overrides
      beyond the arguments recorded as the owner's accepted residual risk
      (ADR-0207 Q1, PT-10 Q11); the ops job alone; no runner on a secret; the
      ops account reading `database-url-ops` alone; P1's no trigger; P7's V12
      and V13. The ops job's runs are kept in their own 7-year bucket. G1
      proves the rest ("Open in PT-10a12b").*
      *Amended in PT-10a13: G1's part is `docs/g1-check-list.md`,
      G1-15, G1-16, G1-18 and G1-31 to G1-35.*
- [ ] **The bundle's inputs are not checked** (ADR-0206, Risks). A new
      dependency of `apps/ops` grows the bundle without a guard
      failing, and third-party code inlined into it (`zod` today)
      leaves no manifest in the image, so it is outside the SBOM and
      Grype's scan. How to close that gap (a check of esbuild's
      metafile, or a list of bundled packages) is the CTO's call.

## Open in PT-9c1 — what the provisioning role leaves open

- [ ] **The role keeps PostgreSQL's defaults for `PUBLIC`.** The grants file
      adds only the CTO's five statements, six privileges in all
      (ADR-0206 Decision 4); like any role, the one it is applied to
      also holds what `PUBLIC` holds: `CONNECT` and `TEMPORARY` on the
      database, `USAGE` on schema `public`, `EXECUTE` on functions and
      `USAGE` on types. Measured locally on PostgreSQL 16, the file's
      own `USAGE` on `public` is therefore redundant, and each of its
      five table privileges, revoked alone, makes the command exit 3.
      Whether PT-10 revokes `TEMPORARY` (temporary tables are the one
      table creation left) from `PUBLIC` on the production database is
      PT-10's call, with the CTO; PT-9c1 changes no default.
      *Amended in PT-10a6 (ADR-0216 Decision 7): the CTO's call C12
      revokes `TEMPORARY` from `PUBLIC` in
      `infra/database/revoke-public-temporary.sql`, applied at G1 and in
      `production-mode` before the ops command runs, proved for the ops
      role only (C-18). The other defaults stay.*

## Open in PT-9c2 — what the owner's answers of 2026-12-02 leave open

- [x] **Close the purchase page in production until generation exists**
      (Q7, ADR-0207; PT-9e): a small launch-gate PR, with no break-glass
      fallback. A provisioned plan reaches the page, so it is a
      precondition of `docs/operator-procedures.md`.
      *Amended in PT-9e: built (ADR-0210). The purchase service, the
      buy page and the Units page close in production, configured or
      ambient; `production-mode` checks it.*
- [ ] **Restate ADR-0053's self-service terms in the sales contract
      template** (Decision 1A's term, Decision 3A's cancellation and
      refund; Q8, ADR-0207), before a Standard or Premium contract is
      sold. Not repository work.
- [ ] **Where the procedure's evidence is kept.**
      `docs/operator-procedures.md` (step 7) names what to keep, the
      contract's number, the written activation confirmation (Q3) and
      the run's time; where it is kept is not decided.
- [ ] **Put `docs/operator-procedures.md` in force.** Its preconditions
      are PT-10's job, G1's run and S9 proof, the break-glass audit
      mechanism (the CTO's call C-10), PT-9e and A4's authorization of
      G3. Until all hold, it stays a target.
      *Amended in PT-9e: PT-9e is built (ADR-0210).*
      *Amended in PT-10a7: the break-glass audit mechanism is built in
      code (ADR-0217 Decision 3); G1 proves it.*
      *Amended in PT-10a13: `docs/operator-procedures.md` gains
      "The ops job on Cloud Run": the job, its runners, the command,
      the receipt through `vtv-ops` and the rotation. It stays a
      target until every precondition holds.*

## Open in PT-9d1 — what the Enterprise agreed monthly amount leaves open

- [ ] **An Enterprise subscription written before PT-9d1 has no amount
      for good.** The row is written once, so every later run of the
      command for it is refused as a conflict, and its cycles stay
      unknown to the revenue reader once PT-9d2 counts amounts, which
      keeps the guard paused (ADR-0093 Decision 2; ADR-0208, "Risks").
      Such rows can exist only in development and staging. Whether
      staging is reset, or each such row corrected under break-glass
      (ADR-0207, Q6), before G1 rehearses an Enterprise provision is
      not decided.
      *Amended in PT-9d2: the reader now counts amounts, and the
      database test shows such a row's cycle stays unknown.*
      *Amended in PT-9d3: the Units page shows such a row the ¥298,000
      list price, as before (ADR-0209 Decision 2).*
- [ ] **An agreed amount cannot change during a contract.** No command
      updates it; plan changes are the billing plan's (ADR-0208, "Not
      decided here").

## Open in PT-9d3 — what the Units page's Enterprise price leaves open

- [ ] **What the Units page shows an Enterprise organization with no
      recorded amount** (for the owner). The owner's answer (ADR-0207,
      Q2(c)) covers a recorded amount. The CTO default keeps today's
      ¥298,000 list price with no new message (ADR-0209 Decision 2).
      Such a row exists only in development, staging or a test
      fixture, since PT-9d1 requires the amount. The other option the
      question offered is no price.

## Open in PT-9e — what closing additional Unit purchases leaves open

- [ ] **Reopen sales only by a later PR**, with the owner's yes once
      Paid Provider Activation (A6) is authorized, and after
      `cancel-unit-purchase` and `export-unit-purchases` each have a
      production image and job and the export's destination is decided
      (ADR-0207, Q7; ADR-0210 Decision 5).

## Open in PT-10a1 — what the infrastructure check and npm removal leave open

- [x] **The `infrastructure` job's time limits: the owner's PT-10 Q1
      (T14).** The job at most 20 minutes, its steps 3 to 5 each
      (ADR-0212 Decision 7). *Answered by the owner on 2026-12-02 at
      08:48Z: all PT-10 questions as recommended. The owner approved
      the 20-minute job limit with step limits inside it; the step
      values are the CTO's.*
- [ ] **Confirm that the registry serves the locked build.** The build
      environment could not reach `registry.opentofu.org`; the lock
      file holds the hashes of OpenTofu's signed build, read from its
      release, and the registry's metadata names the same 15 hashes
      (ADR-0212 Decision 1, Risks). The first CI run of `init
      -lockfile=readonly` proves the bytes, or fails closed.
- [ ] **How often OpenTofu and the provider are re-pinned.** Not
      decided (ADR-0212); PT-10 Q8 names ClamAV's and the Node.js
      base's cadence only.
- [ ] **G1 gives the state backend from outside the repository**
      (ADR-0212 Decision 3), in a copy of the root, with the bucket of
      PT-10 Q13 by `-backend-config`; and compares the project's
      enabled services against `apis.json` (the CTO's call C-22),
      which until it exists the output `enabled_services` lists
      (ADR-0212 Decision 6). *Amended in PT-10a2: `apis.json` exists,
      and P1 holds it equal to the APIs the code enables (ADR-0214
      Decision 3).*
      *Amended in PT-10a13: documented as G1 checks G1-01 and
      G1-03 (`docs/g1-check-list.md`); the backend is the release
      procedure's step 2.*
- [ ] **Check the npm removal again after the next base digest
      refresh.** The runtime images remove the base image's npm, npx
      and corepack (ADR-0213) because GHSA-ghv9-86vm-4v8m had no fixed
      base on 2026-12-02. With a new digest, read the build's own
      check, the image jobs and the scans again for this finding. Who
      may accept a critical finding stays open ("Open in PT-6b").

## Open in PT-10a2 — what the policy engine leaves open

- [x] **How G1's plan, with real inputs, is checked.** P12 holds the
      inputs to CI's fake fixture, so the engine refuses a plan of
      real values (ADR-0214 Decision 4). Whether G1 runs P1 and P13
      alone on its credentialed plan is open.
      *Amended in PT-10a13: documented as G1 check G1-09; the
      release procedure's engine step waits on it, and no apply
      follows until the CTO decides.*
      *Closed in PT-10a14 (ADR-0221): every rule runs on G1's plan,
      with `--real`, under which P12 refuses any fake value or shape
      of CI's fixture instead of requiring it. What a plan of
      resources that exist still meets is G1-09's and "Open in
      PT-10a14".*
- [x] **P1's counts of the CTO's call C-17**: one service and two
      jobs with `workloads` on, none with it off. They come with that
      input and those resources, PT-10a10 and PT-10a12 (ADR-0214
      Decision 3). *Amended in PT-10a10 (ADR-0219 Decision 1): P1
      counts the service, one with `workloads` on and none with it
      off, and refuses any other; the jobs' counts are PT-10a12's.*
      *Done in PT-10a12 (ADR-0220 Decision 9): P1 counts both jobs as well, each
      once with `workloads` on and none with it off, and CI runs the engine on a
      plan of each.*
- [ ] **A location left to Google's default passes P13.** A location
      planned null, such as Cloud SQL's backup location left
      unwritten, is not refused (ADR-0214 Decision 5). PT-10a6 and
      each milestone adding a type with an optional location write it
      as `var.region`, or P13 requires it for that type.
      *Amended in PT-10a4: the subnet's `region` and the registry's
      `location`, optional in the schema, are written as `var.region`
      (ADR-0215 Decision 8); P13 still does not require them.*

## Open in PT-10a3 — what the owner's list and P7 leave open

- [x] **clamd.conf keys and container environment values on the
      list.** P7 refuses a `file:` or `env:` address today; PT-10a8
      and PT-10a10 compare them when they write those values
      (ADR-0214 Decision 8). *Amended in PT-10a8 (ADR-0218 Decision
      5): our `clamd.conf`'s keys and our ClamAV image's `ENV` values
      are listed under `file:` and compared; a container's
      environment in the plan stays PT-10a10's.* *Amended in PT-10a10
      (ADR-0219 Decision 7): `env:web/KEEP_ALIVE_TIMEOUT` is listed
      (V2), and P7 refuses it not written or planned as listed, and an
      owner's setting of a container with no entry.*
- [ ] **The citation check reads text, not meaning.** Cited lines that
      hold an entry's id and value pass; a reviewer still checks that
      they record the owner's answer, since the repository has no
      code owner rule (S6; ADR-0214 Decision 9).
- [ ] **A computed location key is not read by the preflight**: one
      computed by an expression, such as `(local.k)`,
      `lower("LOCATION")`, `zipmap`, `jsondecode`, an index, a
      conditional or a for expression's key iterator. A literal, an
      escape and parentheses around a literal are read, on one line
      or across an open `(`; any template or heredoc in a root file
      (its `.tf` files, lock file and fixture), comments included, a
      code line ending inside a string, a code line starting with
      `=>` and an iterator named `var` are refused (ADR-0214
      Decision 14).
      Revisited when a milestone allowlists a type taking an object
      with a location field, or needs a template.
      *Amended in PT-10a4: none of its six types takes an object or
      nested attribute with a `location` or `region` field (read in
      the schema; the bucket's `custom_placement_config` is a block
      P5 refuses), so this stays open for a later type.*
- [x] **P7 does not see where a `dynamic` block writes a field.** An
      `absent` or `fixed` entry for such a field is not refused when
      written there; only its planned value is read. No time field is
      listed today, so the milestone that first lists one in a nested
      block (such as a bucket's `lifecycle_rule.condition.age`)
      refuses `dynamic` blocks on that type or reads them (ADR-0214,
      "A further risk").
      *Closed in PT-10a4 (ADR-0215 Decision 7): measured, a `dynamic`
      block is absent from the plan's configuration, so the preflight
      refuses one in any root file, whatever its type; the list's
      first entries, V23 to V27, are mostly in nested blocks.*
- [ ] **The name lint flags words, not meanings.** A time or lock
      field whose words match no stem is never classified, so each
      milestone adding a type reads its unflagged fields for a time
      value and adds a stem or lists it in `time-fields.json`
      (ADR-0214 Decision 10).
      *Amended in PT-10a4: its six types were read; the bucket's
      `autoclass` leaves and `default_event_based_hold` are listed
      as time fields, and `rpo` is not one (ADR-0215 Decision 6).*
      *Amended in PT-10a5: its six types were read; a binding's
      `condition` could hold a time and is refused by P6 instead of
      classified (ADR-0215 Decision 15).*
      *Amended in PT-10a6: its two types were read; a database flag's
      `value` and `switch_transaction_logs_to_cloud_storage_enabled`
      are listed as time fields (ADR-0216 Decision 6).*
      *Amended in PT-10a7: its five types were read; a log bucket's
      `retention_days` and `locked` are time fields, and no unflagged
      field holds a time (ADR-0217 Decision 10).*

## Open in PT-10a4 — what the network, bucket and registry leave open

- [ ] **The subnet's and the peering range's sizes are inferred.** A
      `/24` for Direct VPC egress and a `/16` for private services
      access are the CTO's constants; G1 checks that both are free
      and large enough (ADR-0215 Decision 1).
      *Amended in PT-10a13: documented as G1 check G1-04.*
- [ ] **The bucket's `PREVENT` binds from state.** The first apply
      writes it; removing the bucket later takes a reviewed change of
      `deletion_policy` first (ADR-0215, Risks).
      *Amended in PT-10a13: G1 check G1-12 reads it in state after the
      first apply.*
- [ ] **P5 reads public members as text.** `allUsers` or
      `allAuthenticatedUsers` in any written or planned string fails;
      a member known only after apply is not seen. The bindings come
      with the accounts (PT-10a5).
      *Amended in PT-10a5 (ADR-0215 Decision 14): the bindings came. P5
      reads their members too, and P6 refuses on every binding any
      member but a listed account of the project, and a member not
      known when planned.*
- [ ] **Nothing waits for its API on the first apply.** No resource
      references `google_project_service.this`, so on a new project
      G1's first apply could create the network, the bucket or the
      registry before compute, service networking, storage or the
      registry API is enabled. G1 orders them after the APIs, by
      PT-10a13's bootstrap order (F13) or a `depends_on`; nothing is
      applied before G1 (ADR-0215, "Not decided here").
      *Amended in PT-10a5: the secrets, accounts, role and bindings are
      in the same case and stay with PT-10a13's order; only the default
      accounts' deprivileging `depends_on` the APIs, since run first it
      would miss the Compute Engine account (ADR-0215 Decision 12).*
      *Amended in PT-10a13: the bootstrap order
      (`docs/release-procedure.md`) enables `apis.json`'s ten services
      by hand before the first apply; G1-05 checks it, and a
      `depends_on` stays the alternative.*
      *Amended in PT-10b2 (ADR-0223): eleven, `monitoring.googleapis.com`
      added.*

## Open in PT-10a5 — what the secrets and accounts leave open

- [ ] **Whether an apply may destroy a secret container.** Its
      `deletion_policy` is left at the provider's default `DELETE`,
      with `deletion_protection` off, so a destroy takes its versions
      at once (V28: no delayed destroy), and losing
      `mfa-secret-key` locks every MFA user out (ADR-0065). A guard
      like the bucket's `PREVENT` needs its own decision (ADR-0215,
      "Not decided here").
      *Amended in PT-11b4 (ADR-0228): the tenth container,
      `database-server-ca`, takes the same default; once PT-11b5
      mounts it, a destroyed version leaves no container able to
      start until a version is added again.*
- [x] **Bind each secret name to its container (C-10, PT-10a10).**
      P2 checks that an environment name taken from a secret is one of
      the seven of `secrets.json`, not that its `secret_key_ref` names
      the container that name belongs to, such as `DATABASE_URL` to
      `database-url-web` on the web service. The first Cloud Run
      resource's milestone adds that mapping (ADR-0215, "Not decided
      here"). *Amended in PT-10a10 (ADR-0219 Decision 3):
      `infra/policy/web-env.json` binds the web service's seven names,
      and P14 refuses another container or a version not a number;
      the jobs' names are PT-10a12's.*
      *Done in PT-10a12 (ADR-0220 Decision 9): `infra/policy/jobs.json` binds
      each job's one name, `DATABASE_URL`, to `database-url-migrate` or
      `database-url-ops`, and P14 refuses any other name or container.*
- [ ] **Grants made outside the code are not seen offline.** P6 reads
      the code's bindings: a binding added by hand, or an Editor grant
      made after the deprivileging, passes. G1 reads the project's,
      the bucket's and each secret's IAM policy against `iam.json`
      (PT-10a13's G1 list).
      *Amended in PT-10a13: documented as G1 check G1-07.*
- [ ] **What Cloud Run needs, proved at G1**: that its service agent
      pulls images from the project's registry with no grant to a
      workload account, and whether a private-IP Cloud SQL connection
      needs `roles/cloudsql.client`. Either found needed is a reviewed
      change to `iam.json` (ADR-0215 Decision 11).
      *Amended in PT-10a13: documented as G1 check G1-08.*
- [ ] **The default accounts after the first apply.** G1 checks that
      the default Compute Engine account holds no Editor; ordering the
      deprivileging after the APIs is inferred to be enough (ADR-0215
      Decision 12). Organization policies are Q13's.
      *Amended in PT-10a13: documented as G1 checks G1-06 and
      G1-02.*
- [ ] **Planned text known only at apply is not scanned.** P2 reads
      the plan's values known when planned and the files' text; a
      value built from a resource's attribute is unknown when planned,
      so a secret folded into it, if not itself a pattern P2 finds in
      the files, is not seen. The preflight refuses the calls that
      read the operator's machine, render a template or are new at
      each apply (any `file` name, `templatefile`, `uuid`,
      `timestamp` and the like); the rest waits for a reader of the
      code's expressions.
- [x] **A Cloud Run service's account and environment names must be
      known when planned (PT-10a10).** P6 refuses a service or job with
      no account; it does not yet refuse one whose account or
      environment name is known only at apply, or an account not on
      `iam.json`. The milestone that lists those types adds both.
      *Amended in PT-10a10 (ADR-0219 Decision 7): P6 refuses a service
      or job whose account is known only at apply or not on
      `iam.json`; P14 refuses a web container name not written as a
      constant. The jobs' names are PT-10a12's.*
      *Done in PT-10a12 (ADR-0220 Decision 9): P14 holds each job's names to
      `jobs.json`, P6 lists both jobs' accounts, and a Cloud Run resource with
      no account listed for it is refused.*

## Open in PT-10a6 — what Cloud SQL leaves open

- [ ] **Run the web app as a non-owner database role (C-18).** The
      `TEMPORARY` revoke is proved for the ops role only: in
      `production-mode` the web app connects as the container's
      superuser, which no revoke binds. Running it as a role holding
      only what it needs is its own change (ADR-0216 Decision 7).
- [x] **V22 refuses every database flag.** It is listed `absent` on
      `settings.database_flags.value`, so the `cloudsql.enable_pgaudit`
      flag of PT-10a7 (C-24) fails P7 until P7 reads a flag by its
      name; P15 keeps refusing the three time-limit flags by name
      (ADR-0216 Decision 4).
      *Closed in PT-10a7 (ADR-0217 Decision 8): an entry may name one
      block of a list; V22 is three `absent` entries by flag name, the
      two pgaudit flags are V29c, and any other flag has no entry.*
- [ ] **Time fields P15 refuses.** A replica's retry, heartbeat and
      lag limit and a read pool's cooldowns plan unknown and are in
      `not-time.json` because P15 refuses them, written or planned
      set; the managed connection pool's flags are left unclassified,
      as P15 refuses the pool. The milestone that adds a replica, a
      read pool or the pool lifts that refusal and lists them as time
      fields with the owner's values (ADR-0216 Decision 6).
- [ ] **Disk auto-resize has no limit.** `disk_autoresize` is left at
      the provider's `true` with no limit, so storage, and its cost,
      grows unbounded; a limit is a cost question for G1 (Q12;
      ADR-0216 Decision 3).
      *Amended in PT-10a13: documented as G1 checks G1-17 and G1-36.*

## Open in PT-10a7 — what the logs leave open

- [ ] **No token in any URL (S3, C-14).** Upload and download links
      and the invitation, email verification and password reset pages
      carry `token` in the query string, so Cloud Run's request logs
      record it; the exclusions drop those entries (ADR-0217 Decision
      6). Moving the token out of the URL is later application work.
- [ ] **A token in a request's `Referer`** (C-14): the exclusions read
      `httpRequest.requestUrl` alone. A request a token page's browser
      starts before it reads the page's `strict-origin` tag may carry
      the page's full address in `Referer` and be kept 30 days in
      `vtv-app-logs` (inferred). G1 checks a token page's own requests
      for it; widening the filter to `httpRequest.referer` is the
      CTO's call (ADR-0217 Decision 6).
      *Amended in PT-10a13: documented as G1 check G1-20.*
- [ ] **G1 proves every logging filter** (ADR-0217, Risks): the
      record keeps each job's runs, the audit entries that start,
      change or delete either job, every secret read and every
      pgaudit entry, and nothing else; the app logs reach their
      bucket and leave `_Default`; no entry holding `token=` is kept;
      a sink into its own project's bucket needs no grant; and
      `cloudsql.googleapis.com` is the service whose data reads and
      pgaudit entries are recorded; and the sinks' destinations, built
      as the bucket's id form, are taken. PT-10a13 puts each on G1's
      list.
      *Amended in PT-10a13: documented as G1 checks G1-18 and G1-19.*
- [ ] **pgaudit on the break-glass role at G1** (C-24): a person
      creates the extension and sets `pgaudit.log = 'all'` on that
      role alone, then proves the setting change, a `SELECT`, a write
      (`INSERT`, `UPDATE` or `DELETE`) and a DDL statement are each
      recorded with `DATA_READ` alone. If a write is not, `DATA_WRITE`
      goes back to the CTO; it is not turned on before that (ADR-0217
      Decision 3).
      *Amended in PT-10a13: the release procedure's bootstrap
      step 4 sets it; documented as G1 check G1-16.*
- [x] **The jobs' names and the runners' view (PT-10a12).** The
      record's filter names the jobs `vtv-migrate-job` and
      `vtv-ops-job`, their accounts' ids; PT-10a12 names its jobs so,
      or changes the filter and `logging.json` in the same PR, and
      binds the runners' `roles/logging.viewAccessor` to `vtv-ops`.
      *Amended in PT-10a12 (ADR-0220 Decision 1): the jobs are named
      `vtv-migrate-job` and `vtv-ops-job`, as the filter names them, and run as
      those accounts. No runner is bound to anything: the runners' view sits on
      the ops job's own bucket, PT-10a12b's (Decision 8).*
      *Done in PT-10a12b (ADR-0220 Decisions 12 and 13): each runner holds
      `roles/logging.viewAccessor` conditioned to `vtv-ops` alone, with
      `workloads` on, and `vtv-ops` sits on `vtv-ops-records`. G1 proves the
      condition ("Open in PT-10a12b").*
- [x] **The ops view shows both jobs: the CTO decides before
      PT-10a12 binds the runners to it.** A view's filter cannot name
      one job, so the runners would also read the migrate job's
      output and the audit entries about both jobs, wider than plan
      6.10 and C-23. Either a record accepts the wider view, or the
      ops job's entries get a sink and a bucket of their own, which
      needs P16's one record bucket changed (ADR-0217 Decision 7).
      *Decided in PT-10a12 (ADR-0220 Decision 8): the wider view is not
      accepted. In PT-10a12b the ops job's entries get their own bucket and
      sink, 2557 days, unlocked; `vtv-records` keeps the migrate job's and the
      break-glass entries; the runners' view sits on the ops job's bucket; and
      P16 admits exactly two named record buckets ("Open in PT-10a12").*
      *Done in PT-10a12b (ADR-0220 Decision 13): the view shows the ops job's
      entries alone, never a migrate run or a break-glass record, so a runner
      reads the run's receipt and no other log (plan 6.10, C-23).*
- [ ] **Break-glass records also stay in `_Default`.** Secret reads
      and pgaudit entries are kept 30 days in Google's global store
      too, readable by anyone with the project's log access, and
      `_Required` keeps Admin Activity entries 400 days there, which
      no project can route out (inferred). Whether `_Default` also
      drops them is the CTO's call (ADR-0217, "Not decided here").
      *Amended in PT-10a13: G1-21 reads what `_Default` keeps
      for the CTO's call.*
- [ ] **Cloud SQL's database logs stay in `_Default`** (Q5(b)).
      Only Cloud Run's entries are routed to the region. PostgreSQL's
      own log (`cloudsql_database`) can hold a customer's email
      address in a `DETAIL` line, such as on a unique-key conflict,
      and is kept 30 days in Google's global store (inferred).
      Whether it also moves to the region is the CTO's call against
      the owner's Q5(b) answer (ADR-0217 Decision 5).
      *Amended in PT-10a13: G1-21 reads it for the CTO's call.*
- [ ] **The cost of the record and the Data Access logs** (T4): 7
      years of entries and every secret read; G1 and the owner.
      *Amended in PT-10a13: documented as G1 check G1-36.*

## Open in PT-10a8 — what our ClamAV image leaves open

- [ ] **Re-pin ClamAV weekly, and at once on a ClamAV security
      release; the Node.js base monthly (the owner's PT-10 Q8,
      applying).** A person's reviewed PR, never a timer: signatures
      are as fresh as the pin, and on 2026-12-02 the pin's were 10
      days old and clamd warned. A ClamAV re-pin changes the storage
      service, `production-mode`'s `CLAMAV_IMAGE` and
      `infra/clamav/Dockerfile` together; CI checks the user ids, the
      entrypoint's socket wait, the inherited health check and
      clamd's values again (ADR-0218 Decision 1). The CTO re-pins
      (Q8); from when is applying's. *Amended in PT-10a9 (ADR-0218
      Decision 7): `production-mode` names no pin now; a re-pin changes
      the storage service and the Dockerfile's `FROM` together, which
      the guard requires equal.*
- [ ] **Whether V31 grows to `BytecodeTimeout`** (10000 ms, ClamAV's
      default, unwritten) and the on-access values, unused: the CTO's
      (ADR-0218 Decision 4).
- [ ] **An `apk` finding cannot be accepted.** The accepted-finding
      format holds `deb`, `npm` and `binary` packages; a fixable
      critical finding in the Alpine image fails `clamav-image` until
      a re-pin fixes it or the CTO changes the format (ADR-0218,
      Risks).
- [ ] **Branch protection names `clamav-image` if checks are listed
      by name (T14).** A pull request shows 12 checks since PT-10a8;
      its 30 minutes are the owner's Q1 answer; naming it is the
      owner's action after the merge.
      *Amended in PT-11a5: 13 checks since PT-11a5, `checks-image` the
      13th; the owner is not asked about required checks (the CTO's
      amendment of 2026-12-03 to the PT-11 decisions).*
- [x] **`production-mode` on our image (PT-10a9) and the sidecar
      (PT-10a10).** P9's plan half, PT-10a10's: the sidecar runs
      `var.clamav_image` by digest with no `ports` and
      `CLAMAV_NO_FRESHCLAMD=true`, the web container depends on it and
      sets `CLAMAV_HOST = "127.0.0.1"`. The image's inherited
      `HEALTHCHECK`, asserted by CI, is not what Cloud Run runs
      (inferred); the startup probe is V5's. *Amended in PT-10a9
      (ADR-0218 Decisions 7 and 8): `production-mode` half done; it
      builds our image and runs clamd in the web container's network
      namespace, and the browser's uploads are scanned on
      `127.0.0.1:3310`. The sidecar stays PT-10a10's.* *Amended in
      PT-10a10 (ADR-0219 Decision 4): the sidecar is written and P9
      holds it. `CLAMAV_NO_FRESHCLAMD=true` is the image's own, so the
      sidecar sets no environment; that it runs is G1's ("Open in
      PT-10a10").*

## Open in PT-10a9 — what `production-mode` on our image leaves open

- [ ] **clamd starts after the web app in `production-mode`, before it
      on Cloud Run.** A container joins only a namespace that exists,
      so CI starts clamd once the web app answers; the sidecar's order
      and its startup probe (V5) are PT-10a10's and are proved at G1
      (C-22), not here (ADR-0218 Decision 7). *Amended in PT-10a10
      (ADR-0219 Decision 4): the order is written; the web container
      `depends_on` the sidecar, so it starts once clamd's startup
      probe passes. G1 proves it ("Open in PT-10a10").*
      *Amended in PT-10a13: documented as G1 check G1-23.*
- [ ] **The `storage` job's ClamAV suite still scans with the official
      image's own configuration**, not our `clamd.conf`; whether it
      moves to our image is the CTO's (ADR-0218 Decision 7).

## Open in PT-10a10 — what the web service leaves open

- [ ] **`KEEP_ALIVE_TIMEOUT` 620 s is measured at G1 (Q6).** It is
      Google's example, not measured; G1 counts 5xx with and without
      it. Another value is the owner's (V2; ADR-0219, Risks).
      *Amended in PT-10a11: the proxies' client keep-alive is 610 s
      (V7, V7b); G1 measures the two together ("Open in PT-10a11").*
      *Amended in PT-10a13: documented as G1 check G1-24.*
- [ ] **The sidecar's order and probe, proved at G1 (C-22).** Whether
      Cloud Run's TCP probe reaches clamd's loopback bind, and whether
      a 1-vCPU clamd loads within V5's 180 s, are inferred; C-22's
      fallbacks apply (ADR-0219 Decision 4).
      *Amended in PT-10a13: documented as G1 check G1-23.*
- [x] **CI plans `workloads` on alone (C-17).** Planning it off as
      well comes with the jobs, PT-10a12. Measured offline: off, from
      a tfvars file, plans no service, and only P12 refuses, for the
      fixture's value. Given as `-var=workloads=false` it plans the
      string `"false"`, which P1 refuses (and P12, for the fixture's
      value), so an off plan reads it from a file.
      *Done in PT-10a12 (ADR-0220 Decision 7): CI writes a second file holding
      `workloads = false`, plans the fixture with it, checks the plan's value
      and runs the engine on that plan; P12 admits `false` for `workloads`
      alone, and CI checks that the first plan's `workloads` is true.*
- [x] **The bootstrap order reads `workloads` from a file.** G1's
      first apply has it off; P1 refuses it given on the command
      line, since the plan records the string. PT-10a13's bootstrap
      document says so, or the CTO has P1 accept the strings
      OpenTofu converts (ADR-0219, Measured).
      *Amended in PT-10a12 (ADR-0220 Decision 7): CI's off plan reads it from a
      file it writes, and P1 still refuses the string; PT-10a13's document is
      still to say so.*
      *Done in PT-10a13: `docs/release-procedure.md` gives every input,
      `workloads` included, from the input file and never by `-var`;
      the bootstrap's first apply has `workloads = false` in it.*
- [ ] **The service's sizes are G1's (Q12).** CPU, memory, instances
      and concurrency are inputs; the fixture's equal Q12's
      recommended ones but are a fixture. CPU between requests
      (`web_cpu_always_allocated`, off in the fixture, Cloud Run's
      default) is not among Q12's answers. With min instances 0,
      every cold start waits for clamd (F14).
      *Amended in PT-10a13: documented as G1 check G1-28.*
- [x] **Reaching the service is PT-10a11's**: the load balancer, the
      `run.app` address and who may invoke it (P4). Until then its
      ingress, "Internal and Cloud Load Balancing", blocks direct
      internet requests, no load balancer exists and the code grants
      no one the invoker role (ADR-0219 Decision 2).
      *Done in PT-10a11 (ADR-0219 Decisions 8 and 9): one global load
      balancer is the way in, port 80 only redirects, the `run.app`
      address and the invoker check are off, no invoker binding
      exists, and P4 holds it. DNS and the certificate are G1's
      ("Open in PT-10a11").*
- [x] **The jobs' halves of P1 and P3 are PT-10a12's**, with their
      environment names and secret containers.
      *Done in PT-10a12 (ADR-0220 Decision 9): P1 holds each job's name, count,
      task count, parallelism and deletion protection, P3 its one container with
      no `command` or `args`, and P14 its names and secret.*
- [x] **P6 names only the web service's account.** Its list of who
      runs as whom holds `vtv-web-run` for the web service alone, so a
      job planned as the web account passes P6 and would read the web
      account's seven secrets; P1 refuses any job until PT-10a12,
      which adds the migrate and ops jobs' accounts to that list.
      *Done in PT-10a12 (ADR-0220 Decision 9): P6 names the migrate job as
      `vtv-migrate-job` and the ops job as `vtv-ops-job`, and refuses a job as
      the web account, the other job's or none.*
- [x] **P11 is not built and no milestone names it.** The plan's P11
      wants every image by digest in the project's own registry path,
      and no worker image (`plan.md` P11). The image inputs are held
      to a digest alone (`variables.tf`, and P9 for the sidecar), any
      registry passes, and CI's fixture names `ci.invalid`, which a
      registry-path check would refuse. The PT-10 split assigns P11 to
      no row; which milestone builds it is the CTO's (ADR-0214 and
      ADR-0219, "Not decided here").
      *Done in PT-10a12 (ADR-0220 Decision 6): the CTO gave P11 to PT-10a12.
      Every image is its own input alone, by digest, under
      `<region>-docker.pkg.dev/<project>/vtv-images/`, and no worker image or
      input passes; the fixture names the fake project's registry path.*

## Open in PT-10a11 — what the load balancer leaves open

- [ ] **610 s against 620 s, proved at G1 (Q6, Q9).** The proxies keep
      an idle client connection 610 s (V7, V7b) and the web container
      620 s (V2); Cloud Run's front sits between them, and how it
      reuses connections is not documented (inferred). G1 counts 5xx.
      *Amended in PT-10a13: documented as G1 check G1-24.*
- [ ] **DNS and the certificate are applying's.** At G1 the owner's
      DNS points `var.domain` at `web_address`; Google issues the
      managed certificate only once that resolves, and HTTPS fails
      until then (inferred). Another `var.domain` replaces it.
      *Amended in PT-10a13: the bootstrap order points DNS after
      the migrate job; documented as G1 check G1-26.*
- [ ] **What the invoker check off admits inside the VPC.** A request
      reaching the service's internal ingress needs no Google
      identity. Its `run.app` address, the one an internal caller
      would use, is off (`default_uri_disabled`), so from outside only
      the load balancer reaches it. Nothing but the service itself
      sends from the VPC today; PT-10a12's jobs will, and G1 confirms
      what they can reach (ADR-0219 Decision 9).
      *Amended in PT-10a12 (ADR-0220 Decision 1): both jobs now send private
      ranges from the VPC through the service's subnet; what they can reach
      there, the service's internal ingress included, is G1's to confirm.*
      *Amended in PT-10a13: documented as G1 check G1-27.*
- [ ] **The backend's protocol and QUIC are Google's defaults.**
      `protocol` is planned unknown and `quic_override` `NONE`, both
      unwritten; G1 reads what Google sets, and writing either is the
      CTO's.
      *Amended in PT-10a13: documented as G1 check G1-11.*
- [ ] **Port 80 redirects with Google's default code, 301.** A browser
      may resend a POST to `http` as a GET; the app's forms post to
      `APP_BASE_URL`'s `https` alone, which G1 confirms.
      *Amended in PT-10a13: documented as G1 check G1-25.*
- [ ] **The CDN's cache times are classified as no time value.**
      Google plans the backend's `cdn_policy` unknown with CDN off, so
      its six cache times are in `not-time.json`; turning CDN on would
      need P4 changed and them on the owner's list (ADR-0219
      Decision 10).
      *Amended in PT-10a13: whether Google returns a default
      `cdn_policy` once applied, which P4 refuses, is G1 check G1-10.*

## Open in PT-10a12 — what the jobs leave open

- [x] **Who may run the ops job is PT-10a12b's.** The CTO split
      PT-10a12 on 2026-12-03: the runner custom role (C-16), its
      binding to `var.ops_runners` on the ops job alone, P8 with one
      failing test per line of ADR-0206 Decision 4, and the runners'
      log access are not built here. Nobody can run the ops job
      through this code until then, and the code binds no one to run
      the migrate job: its release order is PT-10a13's (ADR-0220, "Not
      decided here").
      *Done in PT-10a12b (ADR-0220 Decisions 10, 11 and 14): the role
      `vtvOpsRunner` holds C-16's six permissions and is bound, with
      `workloads` on, to each of `var.ops_runners` on the ops job alone; P8
      has a failing case for each line of ADR-0206 Decision 4. The migrate
      job still has no runner; G1 proves the names ("Open in PT-10a12b").*
- [x] **The ops job's own record bucket is PT-10a12b's** (ADR-0220
      Decision 8): its own 7-year bucket and sink, 2557 days,
      unlocked; `vtv-records` narrowed to the migrate job's and the
      break-glass entries; the runners' view on the ops job's bucket;
      and P16 admitting exactly two named record buckets. Until then
      `vtv-records` keeps both jobs' entries and `vtv-ops` shows both.
      *Done in PT-10a12b (ADR-0220 Decision 13): `vtv-ops-records`, its sink
      and the view on it, `vtv-records` narrowed, and P16 holding both record
      buckets; a test over the filters checks that no entry is lost and none
      is kept in both.*
- [ ] **A job's probe is classified as no time value.** Google plans
      a job container's `startup_probe` unknown when it is not written,
      so its four fields are in `not-time.json` and P7 refuses a probe
      written or planned set on a job. G1 reads that Google sets none;
      if it does, its values go to the owner (ADR-0220 Decision 5).
      *Amended in PT-10a13: documented as G1 check G1-30.*
- [ ] **V13's 300 s and V15's 1800 s are confirmed at G1.** Neither is
      measured; another value is the owner's (ADR-0220 Decision 4).
      *Amended in PT-10a13: documented as G1 check G1-31.*
- [ ] **The image names below the repository are G1's.** P11 holds
      each image to `<region>-docker.pkg.dev/<project>/vtv-images/`
      by digest; the names under it are the fixture's, and building
      and pushing them is G1's and G2's (ADR-0220 Decision 6).
      *Amended in PT-10a13: documented as G1 check G1-35.*
- [ ] **The fixture's image lines are wider than 120 columns.** A
      tfvars value is one literal and cannot be split, nor can a JSON
      string, so the four image values of `infra/policy/inputs.json`
      are wider too (ADR-0220, Risks).

## Open in PT-10a12b — what the ops runners leave open

- [ ] **The runner permission names, proved or trimmed at G1** (C-16).
      `run.jobs.get`, `run.jobs.run`, `run.jobs.runWithOverrides`,
      `run.executions.get`, `run.executions.list` and
      `run.operations.get` are inferred names. G1 runs the ops job as a
      runner with exactly these and trims any not needed through a new
      record; if the custom role cannot run the job, G1 stops, and the role
      is never widened to a predefined one. Whether a runner also needs to
      cancel a run is G1's to report (ADR-0220 Decision 10).
      *Amended in PT-10a13: documented as G1 check G1-32.*
- [ ] **A run with overrides is recorded (PT-10 Q11).** G1 starts a run
      with arguments, and one with an environment override, and proves
      that `vtv-ops-records` keeps each with its principal and its
      overrides, and that the view shows them (ADR-0220 Decision 11).
      *Amended in PT-10a13: documented as G1 check G1-33.*
- [ ] **The view accessor's condition grants exactly the view.** G1
      proves that a runner reads `vtv-ops` with that one conditioned
      binding, and nothing else: not `_Default`'s `_AllLogs`, not
      `vtv-records`, not `vtv-app-logs`, and not the bucket itself; and
      that the expression's resource name is the form Google checks
      (inferred; ADR-0220 Decision 12). The provider also offers
      view-level IAM (`google_logging_log_view_iam_member`); G1 checks
      whether it exists for this view and is preferable, and if the
      condition does not grant exactly the view, a change goes back to
      the CTO through a new record.
      *Amended in PT-10a13: documented as G1 check G1-22.*
- [ ] **The ops job's own filter is proved at G1** with the others:
      `vtv-ops-records` keeps the ops job's runs and the audit entries
      about it, and `vtv-records` no longer does (ADR-0220 Decision 13).
      *Amended in PT-10a13: documented as G1 check G1-18.*
- [x] **Rotate `database-url-ops` after any suspected override misuse**
      (C-23): an override can print it into the ops job's record, which
      both runners read through the view. PT-10a13's operator procedure
      is to say so (C-23).
      *Done in PT-10a13: `docs/operator-procedures.md`, "After a
      suspected override misuse", rotates it, by a deployer.*

## Open in PT-10a13 — what the release procedure leaves open

- [ ] **How a person reaches the private-IP instance at G1** (C-17;
      ADR-0216, "Not decided here"). No record decides it, and
      PT-10a13 does not choose it: the roles, the grants files,
      pgaudit's setting, a break-glass session and the rotation of
      `database-url-ops` wait on it (`docs/g1-check-list.md`, G1-13).
      The rotation's apply also waits on G1-09.
- [ ] **The web and migrate database roles.** Which roles
      `database-url-web` and `database-url-migrate` name, and their
      privileges, are named by no record; the ops role's are the
      grants file (G1-15). C-18 keeps the web role's narrowing later
      work. The CTO's, before G1.
- [ ] **Who the deployers are and what they hold.** The code binds no
      person but the runners, so their permissions are granted outside
      it; Q13 names the state bucket "deployers only". The records
      limit them: no run permission on `vtv-ops-job` for a deployer
      who is not a runner (ADR-0207 Q1), and, for such a deployer, no
      read of `vtv-ops-records` (C-23). Who they are, and whether a runner may
      also be one, is the owner's, at G1 (G1-07). A deployer's grant
      that cannot be built within those limits goes back to the CTO
      through a new ADR.
- [ ] **A pushed image is built again.** CI builds and scans each
      image and pushes nowhere; G1 builds from the released commit with
      the same command and pushes that, which is not "the image digest
      CI built" of `operator-procedures.md`'s precondition 1. How a
      pushed digest is tied to CI's build and scan, for example CI's
      SBOM and Grype scan run on the pushed digest before apply, is the
      CTO's; no record gives it to G2 (G1-35).
- [ ] **The ops job's output is also in `vtv-app-logs`.** Its filter
      takes every `cloud_run_job` entry, kept 30 days (ADR-0217
      Decision 5), so a dumped `database-url-ops` (C-23) and another
      organization's plan (precondition 3) sit there too, readable by
      whoever reads that bucket. The CTO's, through a new ADR, if
      G1-34 finds a reader who may not run the ops job.
- [ ] **A release whose commit changes `infra/tofu/`.** The release
      procedure applies the migrate image alone, then the web image; a
      commit that changes other infrastructure would show it in the
      first plan, before the migrate job. The release stops; how such
      a release is ordered is the CTO's.
- [ ] **Who authorizes a break-glass act** other than a mistaken
      provision (ADR-0207 Q6). `SaaSOperations.md`'s rule (ADR-0193
      Decision 5) names no approver, and T15 names who holds production
      database access, not who approves each act. The owner's or the
      CTO's, before the first production break-glass act (G3).
- [ ] **The first web revision starts before any migration.** One
      switch makes the jobs and the service in the bootstrap's second
      apply; no user reaches it before DNS points at it, which waits
      for the migrate job's exit 0 (inferred; G1-26).
- [ ] **The ops image changes with the web image**, after the migrate
      job, in the release procedure's step 7: ADR-0192 Decision 2's
      order, read for the ops image too. The CTO's to confirm.

## Open in PT-10a14 — what the engine's real-plan mode leaves open

- [ ] **A stored empty value counts as set.** Each rule's "written or
      planned set" test refuses a stored `""`, `false` or `0`: P1, P2,
      P3, P4 (`cdn_policy`, G1-10, among them), P5, P9, P15 and P16.
      CI's create plan holds such fields null or unknown; which ones
      Google returns once applied is G1-09's to measure, and how each
      rule reads them the CTO's (ADR-0221 Decision 4).
- [ ] **Time fields Google returns.** A classified time field planned
      null or unknown on a create, such as a job's probe (G1-30), may
      plan known once applied, and P7 refuses it with no entry. G1-09
      measures which; a value is listed only with the owner's answer
      (ADR-0221 Decision 4).
- [ ] **The instance's CA certificate and P2.** A plan with state may
      hold `server_ca_cert` as Google's PEM certificate (inferred),
      which P2's text pattern refuses. Whether P2 admits a public
      certificate at that path is the CTO's once G1 reads it
      (ADR-0221 Decision 4).
- [x] **The bootstrap's image inputs.** The first apply comes before
      the registry exists. The CTO decided (ADR-0221 Decision 4):
      `--real` admits digests of zeros while `workloads` is off, an
      explicit "no image yet", and refuses them with it on.
- [ ] **A runner removed, and P6.** P6 refuses a runner's binding or
      an audit config planned destroyed or replaced. G1's plan with
      state plans one destroyed when a person leaves `ops_runners`,
      such as a change of ADR-0207 Q1's delegate, so P6 refuses that
      plan. How such a change passes the engine is the CTO's, through
      a new ADR; P6 is not loosened (ADR-0221 Decision 4).
- [ ] **Inputs checked only for fake values.** In real-plan mode
      only P12's fake check and P2's leak patterns read the mail
      settings (`smtp_host`, `smtp_ehlo_name`, `email_from`) or the web
      service's and ClamAV's sizes, and `variables.tf` validates none
      of them, so any value of their kind with no fake value or leak
      passes, a string's `""` included. The web app's environment
      schema holds the mail settings when it starts, and the person
      reading the plan at the engine step holds all of them. Whether
      a rule holds them is the CTO's (ADR-0221 Decision 2).

## Open in PT-10b1 — what the two upload lines leave open

- [ ] **The upload's error lines are not guarded.** A logger that
      throws while writing `ORIGINAL_NOT_DELETED` (ADR-0196) or
      `DERIVATIVE_NOT_DELETED` (ADR-0201) ends the completion with
      that error, after the refusal is written and before its audit
      entry; the two warnings of ADR-0222 are guarded. The web app's
      logger throws only if its output does (inferred). Whether those
      lines get the same guard is the CTO's.
- [ ] **No line for a photo left `SCANNING`, and no asset on the
      scan-failure line.** The first needs a rule on when a scan is
      abandoned ("Open in RD-5a"); the second, an asset the scanner's
      adapter does not see (`adapters.ts`), and AL1 needs only the
      count. Neither is built in PT-10b (ADR-0222, "Not decided
      here").
      *Amended in PT-12a3: the first half is answered in part. PT-12a2
      (ADR-0232) ends a photo left `SCANNING` `FAILED` on the next
      upload request in its organization after
      `UPLOAD_ABANDONED_AFTER_SECONDS` (the owner's 15 minutes), with no
      sweep or timer, and logs one `UPLOAD_ABANDONED` warning, by code
      and the asset's id, once it is ended. No counter reads that code
      (the CTO's call in "Open in PT-12a2": none before an owner's
      threshold). Still open: no line while the photo waits, and the
      scan-failure line still names no asset.*

## Open in PT-10b2 — what the monitoring types leave open

- [ ] **A monitoring resource's shape is held by no rule until P17.**
      An alert policy, a log-based metric or a channel declared before
      PT-10b3 to PT-10b5 build P17 passes with any shape the generic
      checks of P1, P2, P5, P7 and P13 allow, a credential in a
      channel's `labels` (`auth_token`, `password`, `service_key`)
      included: P2 is not widened to label keys (F12), and P17.1's
      email-only `labels` refuses it. An absence or MQL condition's
      `trigger` and missing-data fields, and an MQL or PromQL
      threshold in the query text, are not P7's; P17.4 refuses those
      conditions. None is declared, a test refuses one in
      `infra/tofu/` until PT-10b3, and none is applied before G1
      (ADR-0223, "Risks").
      *Amended in PT-10b3: P17.1 holds the channels (ADR-0223, "Built
      in PT-10b3"): a credential in `labels` is refused, the planned
      labels being `email_address` alone, and P2 refuses
      `sensitive_labels`. A counter or a policy still meets no P17
      rule; none is declared, and a test refuses one in `infra/tofu/`
      until PT-10b4 and PT-10b7.*
      *Amended in PT-10b4: P17.2 and P17.3 hold the six counters
      (ADR-0223, "Built in PT-10b4"). A policy still meets no P17
      rule; none is declared, and a test refuses one in `infra/tofu/`
      until PT-10b7.*
      *Amended in PT-10b5: P17.4 to P17.6 hold the policies (ADR-0223,
      "Built in PT-10b5"). `monitoring.json` lists none, so P17
      refuses any policy declared before PT-10b7 lists it.*
- [x] **Moved to PT-10b3 at the row's seam.** PT-10b2 passed about 800
      lines, so its triggers (`google_monitoring_uptime_check_config`
      and `google_monitoring_snooze`, with the fragment
      `uptime-check`), `sensitive_labels` in P2's `SECRET_FIELDS` and
      `RULES.P13`'s text naming the three types global, with its
      comment on p13 rather than on `GLOBAL`, are PT-10b3's
      (ADR-0223 Decisions 2, 5 and 7). PT-10b2 stays about 950 lines,
      `schema-good.json` 383 of them; keeping it so is the CTO's call.
      *Amended in PT-10b3: done (ADR-0223, "Built in PT-10b3"), with
      the fragment `uptime-check` refused by P1 alone.*
- [ ] **P7 calls an alert's severity "a time field".** Its refusal
      names every listed field so, `severity` and
      `alert_strategy.auto_close` too; the wording, "an owner's
      field", is for a later PR, by PT-10b5 when P17.4 lists the
      severities (ADR-0223 Decision 6).
      *Amended in PT-10b5: still open. P17.4 compares each planned
      severity with the listed one; P7's wording is unchanged, since
      the CTO's decisions give PT-10b5 no P7 change. No later row of
      the CTO's split table carries it; it waits for a CTO call
      naming its PR.*
- [ ] **CI's step times.** PT-10b2 adds no fragment. The offline step
      plans the fixture twice and every fragment within 5 minutes, and
      the checks run within 3 minutes. Locally, outside Docker, they
      took 14 s and 3 s; the pull request's run gives CI's own. A
      rise of a step limit is the CTO's, a workflow and guard edit
      (F16).
      *Amended in PT-10b3: two fragments added, eight in all, and two
      channels planned; locally 18 s and 4 to 5 s.*
      *Amended in PT-10b4: no fragment added, six counters planned;
      locally 19 to 21 s and 5 s.*
      *Amended in PT-10b5: one fragment added, `log-match`, nine in
      all; locally 21 to 22 s and 5 s.*
- [ ] **Not now, for after G1** (C-15): an uptime check, a recurring
      call we would create whose period is the owner's value and which
      needs a new ADR under ADR-0054 Decision 7; an alert on
      page-policy reports, which no single report line may raise
      (`SaaSOperations.md`); ClamAV memory and Cloud SQL capacity
      alerts.

## Open in PT-10b3 — what the alert channels leave open

- [ ] **A recipient that never receives the mail can still pass.**
      `--real` refuses a recipient under a reserved or local name (P17)
      and under `example.com`, `.net` or `.org` (P12), not a mistyped
      or unregistered domain. Delivery to every recipient is proved by
      G1-39 in staging and by a G3 item after the production apply
      (C-12); both are PT-10b6's to write.
- [ ] **Whether creating an email channel sends mail.** Nothing is
      applied before G1; G1-38, PT-10b6's to write, is to read it and
      the channel's `verification_status` (ADR-0223, "Built in
      PT-10b3").
- [ ] **A change of recipients, by `count`.** Removing one that is not
      the last is planned, by the order of the list, as later
      channels updated in place and the last destroyed (inferred).
      P17 refuses neither; whether an alert's incident or a
      verification follows a changed address is G1's to read.
- [ ] **A credential written beside `email_address` is read only when
      planned.** The configuration keeps the `labels` map's
      references, not its keys, so P17.1 refuses a second key from the
      planned labels alone, with `workloads` on, which CI plans as
      well as off.
- [ ] **Distinct recipients means distinct text.** P17.1 and
      `variables.tf` compare the addresses exactly, so one mailbox
      written twice in another case passes as two recipients, two
      channels mailing one person. Whether to compare them
      lower-cased is the CTO's call; a local part may be
      case-sensitive (RFC 5321).
- [ ] **Real-plan placeholders outside `.notlocalhost`.** S12 keeps
      them under `.notlocalhost` alone; PT-10a14's merged tests use
      `vtv-stg.test`, `vtv-stg.example` and `notexample.test`, under
      reserved names, and `smtp.vtv-stg.notinvalid`, under a name no
      registry holds today (`tests/README.md`, "Fake data in tests").
      Keeping or moving them is the CTO's call.
- [ ] **The rest of the suite under the fake-data rule.** Outside
      `tests/infra/`, tests hold forms the rule refuses: addresses
      under `e.com` (five files in `tests/api/`), `b.co` and
      `example.co.jp`; the look-alikes `notgoogleapis.com` and
      `evilfal.media`, held to refuse them; one-label hosts such as
      `t`; working hosts under `.internal` (`db.internal`,
      `storage.internal`, `metadata.google.internal`); the
      providers' hosts (`fal.media`, `queue.fal.run`,
      `api.wavespeed.ai`) and `github.com`; invented operator names
      such as `Aoi Tanaka`; and mail sent to the local Mailpit.
      Widening the rule and moving them is the CTO's call.

## Open in PT-10b4 — what the counters leave open

- [ ] **Whether the counters see the lines.** Nothing is applied, so
      whether Cloud Run reads each line's `severity` and `jsonPayload`
      as the filters expect, whether a project-scoped counter counts
      lines excluded from `_Default`, and whether Google takes a
      filter's `NOT` clause and its `= ("a" OR "b")` lists are G1's
      (G1-39, G1-40, G1-45; PT-10b6's to write). If a counter misses
      them, the fallback is a new ADR.
- [ ] **A negative check at G1-39** (S7): a line of a counted code
      with another severity or component is not counted. PT-10b6
      writes it with the runbooks, whose first step reads the shape.
- [ ] **M2's uncaught route is Next.js's.** That a running revision
      gives `routePath` without `/route` was read from Next.js 15.5's
      app-route template (inferred) and is G1-39's to see; an upgrade
      may change it.
- [ ] **What the source test reads**: the files `monitoring.json`
      names, the code lists of `clamav-scanner.ts`,
      `smtp-email-sender.ts` and `adapters.ts`, `http.ts`, and the
      four route files named by M2's routes; it calls
      `uncaughtRequestFields` from `failure-log.ts`. A `code` field is
      seen only as a constant of the same file, directly or through an
      object bound by name there. A call's logger is seen only as a
      call of a variable of the same file whose value creates the
      logger with `createLogger`, as `this.deps.log` given by a `new`
      in `property.ts`, or as a receiver spelled as the component's
      name; other loggers, lines and files are not read.
- [ ] **M6 counts `EMESSAGE` as an outage, by inference.** nodemailer
      raises it when the server refuses a message at `DATA`, which a
      relay's content filter could do to a mail carrying a customer's
      text; C-7 names `EENVELOPE` alone as content. Whether a
      customer can cause it is G1-39's to see or the CTO's to class.
- [ ] **`plan-good.json`'s counter entries pass 120 columns**, 34
      lines beside the 11 already there. Each filter is one JSON
      string, which JSON cannot break; the other lines could be
      wrapped. Whether fixtures keep the code width is the CTO's call.
- [ ] **M1's `code` label holds any Node.js transport code** (`E…`,
      up to 32 characters), each an outage (C-7): Node.js's set is
      finite, so the label stays bounded (B-5), but it is not our list.
- [ ] **M3 to M5 count by code, not message** (F15): another `assets`
      line with the same code and severity would count too; none is
      written today.

## Open in PT-10b5 — what the policies' checks leave open

- [ ] **No runbook heading exists yet.** P17.6 reads
      `docs/operator-procedures.md`, which has no alert heading; the
      runbooks are PT-10b6's, and P17.6 meets a real policy only from
      PT-10b7. The line it reads, `Runbook:
      docs/operator-procedures.md, "<heading>".`, and its match, an
      ATX heading line (`#` to `######`) with exactly that text, its
      closing `#` run dropped, outside fenced code blocks, are this
      PR's choice: PT-10b6's headings are to match it (a setext
      heading is not read), or a later PR changes the rule.
- [ ] **P17.5's limits were not re-read for this PR.** The filter's
      are the CTO's reading of 2026-12-03 (F4); the rest are the
      platform research's (2.1, 2.2, 2.4, 7.3). The 1,800 s minimum
      of `auto_close` is stated there for log-based alerts; holding a
      threshold policy on a counter to it is inferred. Whether Google
      refuses anything P17.5 passes is G1's (G1-42, G1-45; PT-10b6's
      to write).
- [ ] **Limits P17.5 does not hold.** A display name over 512
      characters, content over 8,192, more than six conditions and a
      comparison other than greater or less than: P17.4 already holds
      the texts to the listed ones, one condition and
      `COMPARISON_GT`. An absence condition's own minimum is not held:
      P17.4 refuses that kind.
- [ ] **Prompting on close.** P17.4 requires `notification_prompts`
      `OPENED` and `CLOSED` (the plan's section 6); the research reads
      log-based alerts as `OPENED` alone (inferred). Whether Google
      takes `CLOSED` on a threshold policy over a counter is G1-45's.
- [ ] **What the policy suite gives the engine for P17.4 to P17.6**:
      the good plan with two policies `withPolicies` adds, declared
      and planned, `fixture_counter` on M1 and `fixture_builtin` on
      Cloud Run's request count; and `fixtureLists`, the repository's
      lists with `policies` the two, `approved` the repository's
      entries and twelve of the fixture's (five values and a severity
      each), `cite` returning a record of the test's own for
      `docs/decisions/9998-fixture.md`, a file no one writes, and the
      repository's file for any other, and `read` returning
      `### AL0. A fixture alert` for `docs/operator-procedures.md` and
      the repository's file for any other. The P17.5 cases give it
      and the plan other values or another filter alike; one P17.6
      case gives `read` the repository's own, then the heading as a
      plain line, then as `# ` and the heading inside a backtick
      fenced block, then the same inside a `~~~` block, then as `#`
      and the heading with no space; another gives it the heading as
      `## ` and the heading and ` ##`, then a `~~~` block holding `# x`
      followed by `# ` and the heading. One case gives the plan the
      log-match condition alone at `fixture_counter[0]`. The two
      policies' entries were shown equal to the offline plan of the
      same policies in HCL once, in this PR's lab, not in CI: a pin
      bump that changes the plan's shape is not caught by them.
- [ ] **The fixture's values decide nothing.** Threshold 1, 120 s,
      600 s and 3,600 s are the tests' own, chosen to differ from the
      CTO's proposals; `EVALUATION_MISSING_DATA_INACTIVE`, `WARNING`
      and `ERROR` are among the few values Google takes. Q2 and Q3 are
      unanswered, and the owner's values enter with ADR-0224.
- [ ] **"Every channel" rests on the HCL.** P17.4 holds
      `notification_channels` to the reference
      `google_monitoring_notification_channel.alert` alone, with no
      constant. An expression that drops channels, such as a
      `slice()` of `alert[*].name` or a filtered `for` expression,
      records the same reference and would pass (inferred from how
      references are recorded, not run). The planned list is unknown
      at plan time, so P17.5 counts the channel's planned instances.
      That every policy sends to every channel is proved at G1-39;
      PT-10b7's review, or a source test, is to hold the HCL to
      `alert[*].name` exactly.
- [ ] **P17.4 does not require every field written** (the plan's
      B-7). An `alert_strategy` with no `auto_close`, or a threshold
      with no `evaluation_missing_data`, passes P17: an unwritten
      `auto_close` gets Google's 7-day default. P7 refuses one listed
      in `approved-values.json` and left unwritten, but nothing
      requires the entry. PT-10b7 and PT-10b8 rely on review, or a
      later PR requires both once ADR-0224 records the owner's
      values.

## Open in PT-11a1 — what the first-deployment suite's frame leaves open

- [x] **A run with no check exits 0.** Given an empty list, an open
      gate lets `runFirstDeploymentChecks` print the summary with
      every count 0 and exit 0; a refused start still exits 2.
      PT-11a1 holds no check; the decisions' order lets PT-11a5's
      entry and image merge before PT-11a2 to PT-11a4.
      Whether the entry refuses an empty list, or waits for the
      checks, is the CTO's at PT-11a5.
      *Amended in PT-11a5: the entry runs `FIRST_DEPLOYMENT_CHECKS`,
      twenty-seven, never an empty list; the runner still exits 0 on
      one ("Open in PT-11a5").*
      *CTO call, 2026-12-08: the entry never passes an empty list;
      closed with "Open in PT-11a5".*
- [x] **No process-wide crash handler.** The run's own `try` prints
      `{"error":"<code>"}` for a failure it awaits. An uncaught
      exception or a rejection nothing awaits, such as a check's
      stray promise, is printed by Node.js with its stack, which can
      carry a request. PT-11a5's entry is to send both to
      `crashLine` (ADR-0225 Decision 4).
      *Amended in PT-11a5: the entry sends both to `strayFailure`, the
      crash line and exit 1 at once (ADR-0227 Decision 2).*
- [ ] **Unlisted transport codes print as `other`.** `ERROR_CODES`
      lists the adapter's codes, eight transport codes, two
      application codes and `FACTS_REFUSED`; a TLS code such as
      `ERR_TLS_CERT_ALTNAME_INVALID` prints as `other`. Adding a code
      is a change to `report.ts` with its review.
- [ ] **An emulator run outside production is not held to the
      trust-widening settings.** `trustWideningProblems` reports only
      where `NODE_ENV` is `production`, so `NODE_OPTIONS` refuses an
      `emulator` run only there (ADR-0225 Decision 2).
- [ ] **`runtime` rests on two names not yet seen in a job.**
      `cloud-run-job` needs `CLOUD_RUN_JOB` equal to `vtv-checks-job`
      and a non-empty `CLOUD_RUN_EXECUTION`, as Cloud Run's container
      contract documents for jobs; that a job execution sets them is
      to be read at G1 (an item PT-11a9 writes).
- [ ] **A key is held to the run, not to its check.**
      `isFirstDeploymentKey` accepts any canonical key under
      `g1-checks/<run>/`, so a check may name another check's keys of
      the same run; `key(n)` alone builds `<check>/<n>`.
      *Amended in PT-11a2: CL1 relies on it, deleting every key the
      run's list names, whichever check wrote it.*
- [ ] **A declared word is printed as it is.** The report refuses
      any value that is not one of the key's declared words, but it
      cannot tell whether a word a check declares is itself a value
      of the run, such as a bucket name: each check's review must.
      *Amended in PT-11a4b: TK1 declares `vtv-web-run`, the account's
      name in `infra/policy/iam.json`, never an email or a project.*
- [ ] **The probe and the views ask for a token each.** The probe's
      `ask` is its own (C-3). On a `google` run, each of the two
      (views, probe) asks the metadata server when it first sends a
      request, and again on a renewal, after a failed ask or after a
      401 drops the token. No limit or wait follows from it.
      *Amended in PT-11a4b: TK2 asks one more token, and its scopes,
      and TK1 the account's email, each once and never kept; each
      under the token request's own limit.*
- [x] **The a6 stand-in run cannot print `runtime: other`.** C-2
      reads `runtime` from the same two names that open `google`,
      so every open `google` run is `cloud-run-job`; yet the
      decisions' a6 row expects `runtime: other` from a run with
      stand-in `CLOUD_RUN_*` values (C-6), which would print what a
      G1 run prints. How a6 tells a stand-in run from G1 is the
      CTO's; the gate is not changed here.
      *Amended in PT-11a6: built as C-2 reads; every line of the
      stand-in run prints `cloud-run-job`. Only the job it runs in,
      `production-mode`, tells it from G1; the gate is unchanged.*
      *CTO call, 2026-12-08: as built; C-2 stands, and the job, not
      the line, tells the stand-in run from G1.*
- [ ] **The summary has no `gate` field.** The plan's summary line
      (section 3.5) ends with `"gate":{"RP1":...}`. PT-11a1 holds no
      check and prints `{"summary":{...}}` alone; whether PT-11a3,
      which adds RP1, adds the field, or it is dropped, is the
      CTO's.
      *Amended in PT-11a3: RP1 is added, and the summary still prints
      no `gate` field; adding or dropping it stays the CTO's.*
- [ ] **A result may leave out a declared key.** `allowedFacts`
      checks each key a result carries; it does not require every
      key the check declares, so a `pass` can lack a fact its schema
      names (ADR-0225 Decision 3). Whether a check must carry each
      key is for its PR, PT-11a2 to PT-11a4, or the CTO.
      *Amended in PT-11a2: each of its seven checks returns every key
      it declares on each outcome it returns; nothing requires it.*
      *Amended in PT-11a4: LP1 leaves out its counts when the test is
      not answered `200`, SR2 a step's `At` and `Code` when not reached,
      and SR4 a header it cannot read ("Open in PT-11a4").*

## Open in PT-11b1 — what the TLS measurement leaves open

- [x] **Q2 applies: Prisma refuses a certificate naming no host.**
      With `sslaccept=strict` and the CA that signed it, a
      certificate with no SAN is refused by its address, OpenSSL's
      "IP address mismatch" (F4, ADR-0226), and by the name
      `localhost`, "hostname mismatch" (F4b). Research reads Google's
      per-instance CA certificate as naming no host for a private IP;
      that is not measured here. PT-11b6 waits on the owner's Q2.
      *Amended in PT-11b6 (ADR-0229): the owner answered Q2 on
      2026-12-07, the shared CA and one private DNS name; the instance
      writes `server_ca_mode = "GOOGLE_MANAGED_CAS_CA"` and P15
      requires it. The name is PT-11b6b's.*
- [ ] **Prisma reads the last of a repeated key and not two key
      names in capitals.** For `sslaccept`, `sslmode` and `sslcert`
      the last one is read (F9a to F9e, F9i); `SSLMODE` and
      `SSLACCEPT` are not read (F9f, F9g), while the value `STRICT` is
      (F9h). `sslidentity` and `sslpassword` are not measured.
      `URLSearchParams.get` returns the first, so PT-11b3's
      rule (C-10) is to refuse a repeated or case-variant key of the
      five TLS keys. No address reader changes here.
      *Amended in PT-11b3: `databaseTlsProblems` in `@app/shared`
      refuses, in production, any of the five keys given twice or
      spelt in another case or percent-encoded, beside the three
      required parameters; the env schema and the ops command use it.
      What Prisma reads of `sslidentity` and `sslpassword` stays
      unmeasured ("Open in PT-11b3").*
- [ ] **The schema engine is measured on the chain alone.** F8 runs
      `prisma migrate deploy` against `named` by `localhost`, with
      the unrelated CA (refused) and the CA (applied); it does not
      dial `nameless` or repeat F9. That the migrate job's address
      holds `strict` is checked by a person (S7; PT-11b2, PT-11b8).
      *Amended in PT-11b2: `production-mode`'s migration image runs
      `migrate deploy`, `migrate status` and `db execute` with
      `strict` by `db.rd11.test`, and refuses the unrelated
      authority's server with P1011 and OpenSSL's reason. The
      person's check of the deployed address stays PT-11b8's.*
      *Amended in PT-11b3: the person has a tool for it,
      `check-database-address`, which applies the production rule to
      an address on standard input and prints `ok` or `refused`,
      opening no connection; the release step naming it is
      PT-11b8's.*
- [ ] **Authentication is not measured.** The two TLS servers trust
      any role over TLS, with no password (ADR-0226 Decision 2), so
      nothing here exercises a password over TLS; PT-11b2's
      `production-mode` servers use passwords.
      *Amended in PT-11b2: there each server takes `scram-sha-256`
      over TLS alone, and the web app, the migrations, the ops role
      and the runner's `psql` sign in with passwords.*

## Open in PT-11b7 — what the ClamAV outage step leaves open

- [ ] **The three steps have not run.** The build machine has no
      Docker daemon; CI's run of PT-11b7 is their first. Its step
      times are recorded from that run; the job's 60 minutes stay,
      and a rise is the owner's.
- [ ] **The scan's code is inferred.** The ClamAV adapter passes a
      transport's code on, and the step asserts that the web app's
      connect to `127.0.0.1:3310` ends `ECONNREFUSED` before the
      spec runs. The log report requires exactly one `malware-scan`
      warning with `ECONNREFUSED` and M1's message, and fails on any
      other code, a
      finding for the CTO, never a widening of the report.
- [ ] **A clean scan is not read in clamd's log.** Our `clamd.conf`
      sets no `LogClean`, so clamd writes nothing for the re-check;
      the spec reads the completion's `READY`, the two derived
      objects and a signed thumbnail link instead. Whether clamd
      logs clean scans is the CTO's.
- [ ] **The re-check is the panel's request, not the panel.** A
      second Playwright run holds no panel state, so the spec sends
      from the Property page the request the panel's Retry sends for
      a photo failed by a scanner outage: `POST` to the completion
      route with the organization's id, no file. The panel's own
      branch is held by `upload-panel.test.tsx`.
- [ ] **"Holds no place" is read from the Property page's count.** The
      spec compares the `Photos (used/limit)` count before and after
      (ADR-0165); the storage usage read's 0 for a `FAILED` row
      (ADR-0211 Decision 5) is not read here, as the Units page cuts
      its figure to 0.1 GB.
- [ ] **No report is kept for an outage run.** The job keeps the
      browser's report only when the browser step fails; an outage
      run's failure leaves its list output in the step's log, and its
      HTML report replaces the default run's in `playwright-report/`.
- [ ] **The saved state outlives a failed step.** If any step after
      the browser spec saved it fails before the second outage run,
      `signed-in.json` stays in the job's `0700` folder until "Stop
      the stand-ins" deletes the folder.

## Open in PT-11a2 — what the first storage checks leave open

- [x] **PT1 prints an organization policy's refusal as `fail`.** The
      plan calls a `412` with the reason `orgPolicyConstraintFailed`
      an `error`; an `error` line carries a listed code alone
      (ADR-0225 Decision 3), which would drop the reason. PT1 prints
      every outcome but a pass as `fail` with `first`, `second`,
      `reason` and `kept`, so the reason is on the line; both exit 1.
      `checks.test.ts` asserts that line. This departs from plan
      section 4.2; the CTO kept `fail` in decisions.md's amendment of
      2026-12-07, since an `error` line holds a code alone and both
      exit 1. PT-11a9's G1 text must send a PT1 `fail` with that
      reason to G1-02's policy fix, not to a new ADR.
- [x] **CL0 is `observed`.** It prints `leftovers`, the count of
      objects listed under `g1-checks/` before the run writes any,
      and no rule: G1-53 (PT-11a9's) passes at 0, or after a deployer
      removed them with a command limited to that prefix. The CTO
      kept it `observed` (2026-12-07): G1-53 holds the rule.
- [x] **LP3 prints no status.** The plan observes the status of its
      first request. LP3 prints `absent` alone: the adapter's
      `getObject` answers absent only after a `404` and the list that
      proves the bucket, so a status is not read separately. This
      departs from plan section 4.1; the CTO kept it in decisions.md's
      amendment of 2026-12-07, since `absent` implies the `404`.
- [x] **The probe lists outside the run's prefix once.**
      `countUnderRoot` lists `g1-checks/`, every run's names, and
      returns their count alone; `runKeys` lists the run's prefix and
      refuses a name outside it. Neither takes a key or a token from
      the caller. C-3's list of probe functions names neither; the
      views have no list. Each page is asked with the question's
      limit, as the adapter's list is; the pages are not counted, and
      a page token met twice is refused. The CTO accepted both
      functions as additions to C-3 (2026-12-07), needed by S15 and
      CL1. Once PT-11a7 enters the owner's Q3 `300s` (V45) on the
      check job, that limit bounds the pages; until then nothing in
      the probe or the runner does.
      *Amended in PT-11a7: V45, `300s`, is the check job's task
      timeout (ADR-0230).*
- [ ] **WF1's eight writes start together at the call, not on the
      wire.** The eight calls are made before any is awaited; each
      reads and hashes its file before its request, so whether the
      requests overlap at the store is not observed. On the emulator
      one stored and seven answered already stored; a loser ended by
      a transport code (F22) is held by `checks.test.ts` alone. Its
      stand-in write goes on only once all eight calls were made, and
      ends with a code WF1 counts as `other` otherwise, so a WF1 that
      awaited each write before the next fails it.
- [x] **WF1 counts eight transport codes.** F22 lets a loser end with
      a transport code read by `transportCode`, which returns any
      code of its pattern and `STORAGE_UNREACHABLE` or
      `STORAGE_TIMEOUT`. WF1 counts as transport only the eight `E`
      codes of `report.ts`'s list; a loser ended by any other code,
      such as `ECONNABORTED` or `STORAGE_UNREACHABLE`, is `other`, so
      WF1 fails at G1, and such a `fail` with `other` above 0 may be
      a lost race. The CTO kept the eight (2026-12-07): a narrow list
      fails, never passes, on a code not seen yet, and G1 reads that
      line by hand.
- [ ] **WF1 writes its files to the system's temporary folder.** It
      makes a folder of its own there and deletes it however the race
      ends. That the check image's user can write there is PT-11a5's.
      *Amended in PT-11a5: the image's `/tmp` is the base image's,
      root's, mode 1777, as `checks-image` asserts; a read-only run's
      is PT-11a6's ("Open in PT-11a5").*
      *Amended in PT-11a6: `production-mode`'s run has `--tmpfs /tmp`
      beside `--read-only`, and WF1 passed there on the build
      machine's run of the step; CI's run is its first on GitHub's
      runner.*
- [x] **CL1 cancels no session.** PT-11a2's checks open none; the
      resumable checks and their cancel are PT-11a3's.
      *Amended in PT-11a3: CL1 now sends one cancel to each session
      the probe holds before it deletes the run's keys, and RP1 and
      RP1b send the staging sink's client's cancel to each upload
      they hold; a session whose `Location` the session rule refused
      is sent none ("Open in PT-11a3").*
- [ ] **PT2 sees no soft delete on the emulator.** The emulator keeps
      no deleted object, so its `second: "CREATED"` says nothing of
      Google's soft delete; G1 reads it.
- [ ] **No entry runs the seven checks.** Besides their unit tests
      (`checks.test.ts`, CL1, LP3, PT1 and WF1 on an in-memory store),
      only the emulator test runs them.
      `FIRST_DEPLOYMENT_CHECKS` lists them in order, CL0 first and CL1
      last; PT-11a3 and PT-11a4 add theirs before CL1, and the entry
      that runs the list is PT-11a5's.
      *Amended in PT-11a3: the list holds ten, RP1, RP1b and RP2
      before CL1; besides the unit tests, only the emulator test runs
      them, in CI's `storage` job.*
      *Amended in PT-11a3b: fifteen, RP3, RP4, RP5, RP6 and RP6b
      after RP2; still only the unit tests and the emulator test run
      them.*
      *Amended in PT-11a3c: seventeen, WF2 and WF3 after WF1; still
      only the unit tests and the emulator test run them.*
      *Amended in PT-11a4: twenty-three, LP1 and LP2 after CL0, SR1 to
      SR4 after RP6b; still only the unit tests and the emulator test
      run them.*
      *Amended in PT-11a4b: twenty-seven, TK1 to TK4 after SR4; still
      only the unit tests and the emulator test run them.*

## Open in PT-11a3 — what the first part of the resumable checks leaves open

- [x] **RP3 to RP6b are PT-11a3b's.** The PR passed 800 changed lines,
      so it stops at the named seam; WF2 and WF3 move to PT-11a3b by
      the CTO's order at the named seam. The probe's status query,
      single cancel and wrong-MD5 last chunk go with RP3 to RP6b. A
      script on the build machine, not the repository's code
      (`pt11/lab/PT-11a3/measure-emulator.mjs`),
      saw `fake-gcs-server` 1.56.1 answer: a status query after one
      256 KiB chunk `200`, storing the 262,144 bytes, with `Range:
      bytes=0-262144`, one byte more than it kept; a `DELETE` on an
      open session `499`, after which a last chunk still stored the
      object (`200`); a middle chunk of 1,000 bytes `308` with
      `bytes=0-999`; a last chunk with a wrong MD5 `200`, stored; and
      a `DELETE` after a last chunk refused `412`, `499`. The probe's
      `sendChunk` is in this PR, tested on a stand-in; no check of this
      PR sends it, and RP3 to RP6b will.
      *Done in PT-11a3b: RP3 to RP6b and the probe's status query,
      single cancel and wrong-MD5 last chunk are built.
      `first-deployment.gcs.test.ts` saw each status above, RP4's
      `Range` read as `kept: 262145` and RP5's as `kept: 1000`, and
      whether each key was then stored; it reads that the key exists,
      not its size, so the 262,144 bytes stored are the lab script's
      reading alone. WF2 and WF3 move on to PT-11a3c, PT-11a3b's named
      seam ("Open in PT-11a3b").*
- [x] **This PR is still past the 800 lines after the split.** With
      RP3 to RP6b, WF2 and WF3 moved out it was 1,060 changed lines, no
      lock file. The CTO accepts the size or names a further cut.
      *CTO call, 2026-12-08: the size is accepted for PT-11a3 alone;
      a further cut would part the session rule from its only
      callers. PT-11a3b keeps to the ~800 rule.*
- [x] **RP1 and RP1b go through the staging sink's client, which
      does not say where a `412` came.** As plan section 4.4 and F2
      say, both send `createMultipartUpload`, `uploadPart` and
      `completeMultipartUpload`. The client sends a part once it has
      the next and goes on only from a `308` that kept every byte of
      it, or a `412`; any other answer fails the upload, and the line
      is `error` with its code. It does not say which of the two it
      had, so a `412` at A's first part would read as one at its last.
      Its start fails with `STORAGE_UNEXPECTED_ANSWER` only when the
      session rule refuses the `Location`, which RP1 prints as
      `location: false`. A start answered `412` opens no session; the
      client then reads that upload as lost. The CTO decides whether
      G1 also needs the probe's statuses for these steps.
      *CTO call, 2026-12-08: no; RP1 and RP1b test the client the
      worker uses, and PT-11a3b's RP3 to RP6b read each step's
      status through the probe.*
- [x] **A step not reached is left out of RP1's and RP1b's lines.**
      When a start's `Location` is refused, the line is `fail` with
      `location: false`, and, when B's start is the one refused, the
      counts of A's cancel. The CTO decides whether a line must carry
      every key.
      *CTO call, 2026-12-08: as built; a line carries the steps
      reached, and `fail` with `location: false` says why it
      stopped.*
- [ ] **A refused `Location` leaves a session no one cancels.** A
      start answered `200` opened a session at the store; when the
      session rule refuses its `Location`, nothing is sent there, a
      cancel included, since that would send the store's token to an
      address the rule refused. Google ends it a week after it started
      (ADR-0161). The probe counts each such start in CL1's
      `uncancelled`, so CL1 fails; RP1 and RP1b print
      `location: false`.
- [x] **RP1's and RP1b's cancel is recorded, not judged.** Each
      upload they hold, not stored, is sent the client's cancel:
      on the emulator, A after its `412`. `cancelled` counts the
      cancels the client returns from (`499`, `404` or `410`, ADR-0161
      Decision 6), or an upload the client sends no cancel to, one
      refused at its start, `uncancelled` those it fails; neither is in
      the pass rule, since what Google answers a cancel after a `412` is
      RP6b's observed question (F19). On the emulator it is `499`, which
      cancels nothing (ADR-0161). Whether the count joins the rule
      once RP6b has read Google's answer is the CTO's.
      *CTO call, 2026-12-08: it stays out of the pass rule; at G1
      the counts are read by hand beside RP6b's answer.*
- [x] **The probe's steps read four statuses as failures.**
      `sendChunk` throws `STORAGE_FORBIDDEN`, `STORAGE_RATE_LIMITED` or
      `STORAGE_UNAVAILABLE` for `401`, `403`, `429` and any `5xx`, so
      the line is `error` with that code, as the plan's `error` reads
      an unexpected `403`; every other status is returned. A `Range`
      other than `bytes=0-<n>` is `STORAGE_UNEXPECTED_ANSWER`. The CTO
      decides.
      *CTO call, 2026-12-08: as built, the plan's `error` reading.*
- [x] **CL1 judges the probe's cancels.** CL1 sends one `DELETE` to
      each session the probe holds neither finished nor cancelled,
      before it deletes the run's keys, and passes only when each is
      answered `499`, `404` or `410` (ADR-0161 Decision 6), no start's
      `Location` was refused, and the list is then empty. Plan section
      4.7's pass rule is the empty list alone; the CTO decides whether
      an unexpected cancel answer fails CL1. On the emulator the probe
      holds one session, RP2's, answered `499`, which cancels nothing
      (ADR-0161). A session open when the run itself fails, outside a
      check, is not cancelled; Google ends it a week after it started.
      *CTO call, 2026-12-08: as built; an unexpected cancel answer
      fails CL1. Stricter than plan section 4.7, it can only fail,
      never pass, a run.*
      *Amended in PT-11a3b: on the emulator the probe holds two
      sessions at CL1, RP2's and RP5's, each answered `499`; RP6 and
      RP6b let theirs go with their own cancel.*

## Open in PT-11a3b — what the resumable steps leave open

- [x] **WF2 and WF3 are PT-11a3c's.** RP3 to RP6b, with the probe's
      three steps, came to about 650 changed lines with their
      documents. WF2 and WF3 as PT-11a3 first had them are the 192
      lines of code PT-11a3's commit `ddcf65c6` removed; with their
      documents, about 230 more, an estimate, not a build, passing the
      ~800 rule. They move to PT-11a3c at this PR's named seam. The CTO
      decides whether PT-11a3c follows as split.
      *CTO call, 2026-12-08: yes; PT-11a3c follows next, under the
      ~800 rule.*
      *Amended in PT-11a3c: built, WF2 and WF3 with the probe's
      `putWithWrongMd5` and `whenRefused`, under the ~800 rule, so
      PT-11a3c's named seam, WF3, was not used ("Open in PT-11a3c").*
- [x] **RP3 and RP6 pass on narrow answers.** RP3 passes only when the
      wrong-MD5 last chunk is answered `400` and the key is not
      stored, as plan section 4.3 reads WF2's wrong MD5; plan section
      4.4 says "refused". RP6 passes only when the cancel is answered
      `499`, the later last chunk `400` to `499`, and the key is not
      stored. Any other answer fails, or is an `error` line for the
      four statuses below; neither passes, and G1 reads it by hand.
      The CTO decides whether another refusal, such as a `404` to RP3,
      passes.
      *CTO call, 2026-12-08: as built; a narrow rule fails, never
      passes, on an answer not seen yet, as WF1's codes do.*
- [x] **On the emulator RP3 to RP6 are `not-measurable` and RP6b
      `observed`.** Plan section 4.4's CI column reads RP3 to RP6 as
      not measurable, so their lines say so, with what the emulator
      answered, and no rule is applied. RP6b, added by F19, has no CI
      reading; its line is `observed` on both targets, the emulator's
      `499` being its own answer, which cancels nothing (ADR-0161).
      The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **RP6b takes its `412` from RP1b's order, on the probe.** This
      departs from F19's accepted wording in `decisions.md`, "a
      `DELETE` after RP1's `412`": the call is on changing a decided
      design, not on a choice the plan left open. One 256 KiB chunk, a
      create-only write of the key, then the last chunk; only when that
      is answered `412` is the cancel sent and `cancel` printed, the
      order ADR-0161 records as making a last chunk `412` on the
      emulator.
      RP1's two-session race through the staging sink's client already
      sends the client's cancel after its `412` (RP1's `cancelled` and
      `uncancelled`). The CTO decides whether RP6b must use RP1's race
      instead.
      *CTO call, 2026-12-08: as built; F19's wording is changed in
      `decisions.md`. RP6b on the probe gives its write's kind and its
      last chunk's and cancel's statuses, and RP1's cancel counts
      already cover the client's path.*
- [x] **A start that opens no session fails RP3 to RP6b.** As RP1's
      line (the CTO's call of 2026-12-08), each prints `fail` with
      `start` and `location: false`, RP4, RP5 and RP6b included,
      which have no rule otherwise. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The new steps read four statuses as failures.** `queryStatus`
      and `cancel` throw for `401`, `403`, `429` and any `5xx`, as
      `sendChunk` does by the CTO's call of 2026-12-08, so such an
      answer to RP6b's cancel is an `error` line with its code, not an
      observed status. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **RP3's, RP4's and RP5's sessions are CL1's to cancel.** A
      session whose last answer was neither `200` nor `201`, such as
      RP3's refused last chunk, RP4's `308` or RP5's chunk, stays open
      in the probe; CL1 sends it one cancel and fails on an answer
      other than `499`, `404` or `410` (the CTO's call of 2026-12-08).
      On the emulator RP3's and RP4's are finished, RP5's is open. The
      CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **RP6's and RP6b's cancels are judged by their checks, not by
      CL1.** `cancel` lets a session go before its `DELETE` is sent, so
      CL1 neither sends it another nor counts it. On `google` RP6
      fails on any cancel answer but `499`. RP6b prints whatever its
      cancel was answered, such as `400` or `200`, as `observed`, and
      CL1 still passes though that session may be open at the store;
      `401`, `403`, `429` and any `5xx` are an `error` line. As for
      RP1's and RP1b's counts (the CTO's call of 2026-12-08), RP6b's
      cancel answer is read by hand at G1. This narrows "CL1 keeps
      judging the probe's cancels" to the sessions no check cancelled.
      The CTO decides.
      *CTO call, 2026-12-08: as built; RP6b's cancel answer is read
      by hand at G1.*
- [x] **RP4 prints the `Range` as RP1's chunks read it.** `kept` is
      the bytes `bytes=0-<n>` names; the emulator's `bytes=0-262144`,
      one byte more than the 262,144 it stored, prints `kept: 262145`.
      `stored` is whether the key exists, not its size. RP4 does not
      print its first chunk's answer: its reading assumes that chunk
      was kept whole (`308`, 262,144 bytes). The CTO decides whether
      RP4 prints it.
      *CTO call, 2026-12-08: as built; RP4 is `observed`, and a first
      chunk not kept whole shows in its `kept`, read at G1.*

## Open in PT-11a3c — what the racing writes leave open

- [x] **`whenRefused` adds to C-3's list, and WF3 sends 8 MiB.** C-3
      names `putWithWrongMd5(key)` among the probe's functions, not
      `whenRefused`; WF3 needs it, as CL0 and CL1 needed
      `countUnderRoot` and `runKeys`. Its `REFUSED_WRITE_BYTES`, 8 MiB,
      is this PR's choice, the size of the plan's largest object
      (section 3.4, SR2's); the plan gives WF3 none. WF3 writes it to a
      key already stored, so Google is expected to store none of it;
      if it ever stores it, those 8 MiB count toward the owner's Q1
      bound (under `g1-checks/` only, under 24 MiB), a total plan
      section 3.4 inferred before WF3 had a size, and PT-11a4's SR
      checks must fit what is left. The CTO decides all three.
      *CTO call, 2026-12-08: yes to both; PT-11a4 sizes its SR checks
      so the run's total stays under Q1's 24 MiB counting WF3's 8 MiB
      as if stored.*
- [x] **WF3's `early` reads the request's stream, not the store.**
      `early: "false"` says the request had read its whole body from
      its stream when the answer's headers came; bytes read may still
      be in the connection's buffers, so it does not say the store read
      every byte. `"true"` says the answer came first. On the emulator
      it is `"false"`. The CTO decides whether this answers plan
      section 4.3's question for G1.
      *CTO call, 2026-12-08: as built; G1 reads `early` beside the
      status.*
- [x] **WF3 has no rule, yet can end in `error`.** A transport ending
      by one of `report.ts`'s eight `E` codes is `early: "unknown"`
      with no status (F22), as WF1 counts them; any other code, and
      `401`, `403`, `429` or a `5xx` (the probe's rule for its steps),
      make the line `error` with its code, so the run exits 1. Every
      other status is printed as `observed`. The eight include codes
      that mean the connection never opened (`ECONNREFUSED`,
      `ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH`, `ENETUNREACH`), so a
      store WF3's write never reached also prints `observed` with
      `early: "unknown"`, not `error`. The CTO decides whether WF3
      prints an `error` ending as `observed` instead, and whether one
      that never reached the store stays `observed`.
      *CTO call, 2026-12-08: as built; an `error` exits 1, the safe
      way, and a store never reached fails the run's other checks.*
- [x] **WF3 does not print its first write's kind.** It writes one byte
      create-only, then sends its 8 MiB; it does not read whether that
      first write stored, so one the view reads as already stored, as
      it reads any `412`, leaves the line as it is. The CTO decides
      whether WF3 prints it.
      *CTO call, 2026-12-08: as built; a first write that stored
      nothing turns the 8 MiB write into a create, which its status
      shows.*
- [x] **WF2 fails every answer but `400` with nothing stored.** Plan
      section 4.3 gives `400` as pass and a stored write as fail; a
      `404` or a `412` with nothing stored is not named. WF2 prints
      `fail` for it, applying the CTO's call of 2026-12-08 (a narrow
      rule fails, never passes, on an answer not seen yet, as WF1's
      codes do; recorded on RP3 in "Open in PT-11a3b"), and `401`,
      `403`, `429` or a `5xx` is an `error` line. On the emulator the
      line is `not-measurable` with what it answered, by plan section
      4.3's CI column, as RP3's.

## Open in PT-11a4 — what the streamed reads and least privilege leave open

- [x] **TK1 to TK4 and the stand-in are PT-11a4b's.** SR1 to SR4, LP1
      and LP2, with their probe functions and tests, came to 833
      changed lines before any document, past the ~800 rule, so the PR
      stops at its named seam: TK1 to TK4, the token facts in
      `access-token.ts` and the metadata stand-in's email path are not
      built. What stays is still past the ~800 rule, about 1,170
      changed lines with its documents and review fixes, and has no
      further named seam; LP1 and LP2 apart from SR1 to SR4 would be
      one. The CTO decides whether the size stands, and whether
      PT-11a4b follows as split.
      *CTO call, 2026-12-08: the size stands for PT-11a4 alone: it was
      cut at its named seam, and its review and 46 mutations are done
      on this unit. PT-11a4b follows next; from it on the builder stops
      its code near 500 lines, leaving room for documents.*
- [x] **LP1 asks 64 names, fixed from one reading of Google's page.**
      `BUCKET_PERMISSIONS` is every permission the Cloud Storage IAM
      permissions page (read 2026-12-08, a copy dated 2026-12-01) lists
      in its bucket, object, folder, managed folder, Rapid Cache,
      object enrichments, long-running operations and multipart upload
      tables, but `storage.buckets.create` and `storage.buckets.list`,
      which it describes as a project's; its HMAC key and Storage
      Intelligence tables, a project's, folder's or organization's, are
      not asked. The page states no level for the object enrichments
      (`storage.featureConfigs.*`) and long-running operations
      (`storage.bucketOperations.*`) tables; both are asked. The roles
      page, read the same day (a copy dated 2026-12-06), also names
      `storage.managedFolders.update` and
      `storage.buckets.viewSecurityIntelligenceDetails`, which the
      permissions page does not; neither is asked. If Google refuses a
      name as not a bucket's, its answer is not `200` and LP1 fails
      with that status (`error` for `401`, `403`, `429` or a `5xx`);
      the list changes only by a reviewed PR, and nothing reads
      Google's page again. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **LP1 prints counts, never a name.** `held`, `missing` (of the
      four of `vtvWebObjects`) and `surplus`, beside `status` and
      `asked`; a surplus permission is not named on the line, and
      G1-07 still reads the policies to name it. On `google` any status
      but `200` fails, and a `401`, `403`, `429` or `5xx` is an `error`
      line; on the emulator, which answers `404`, the line is
      `not-measurable`. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **LP2 returns every status as a line.** Unlike the probe's steps,
      `bucketMetadata` throws for no status, so a `401`, `429` or `5xx`
      is a `fail` with its code (`STORAGE_FORBIDDEN`,
      `STORAGE_RATE_LIMITED`, `STORAGE_UNAVAILABLE`), not an `error`; a
      `401` fails though the adapter reads it as `STORAGE_FORBIDDEN`,
      since F5's pass is a `403`. Its reason is `insufficientPermissions`,
      `forbidden` or `other`. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **SR1 passes on two answers alone.** A `404` with no bytes, or a
      `200` with the old bytes in full; any other answer fails, read by
      hand at G1, as RP3's and RP6's (the CTO's call of 2026-12-08). The
      generation goes from `fieldsOf` to `readPinned` through the check
      as a decimal string, never printed. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **SR2 writes 6 MiB twice, and prints where each change landed.**
      The plan's 8 MiB, three times (old, overwrite, a second old),
      would pass Q1's 24 MiB with WF3's 8 MiB counted, so the object is
      6 MiB and the second read is of the overwrite's bytes: the run's
      writes total 24,119,401 bytes (`docs/migration-notes.md`).
      `overwriteAt` and `deleteAt`, the bytes the read had handed over
      when each change was made, are this PR's addition; neither says
      whether the store was still sending, on the emulator or on
      Google, nor does any size promise it. A read that fails before
      its change is made, and an overwrite or a delete that fails, is
      an `error` line, never a cut. A cut passes with the adapter's
      codes alone: F4 accepts "any adapter code", and a read cut with
      `other` (a code not listed, which may be a transport code the
      list lacks) or with `CONFIGURATION_ERROR`, `INTERNAL_ERROR` or
      `FACTS_REFUSED` fails, as a narrow rule fails on an answer not
      seen yet. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **SR3 is `not-measurable` on the emulator.** It asks the
      adapter's own question, `fields=size,generation,contentEncoding`,
      and prints `trimmed` and `others`, the count of keys beyond those
      three; the emulator does not apply `fields` (15 more keys), and
      plan section 4.5's CI column reads SR3 as not measurable. On
      `google` it is `observed`. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **SR4 reads through the probe, with a range C-3 does not name.**
      `readPinned` takes a range beside C-3's `(key, generation)`, so
      SR4 prints the status, the `Content-Range` numbers (`start`,
      `end`, `size`), the `Content-Length` (`length`) and whether the
      bytes are those asked (`same`), where the adapter's `readObject`
      would end in `STORAGE_UNEXPECTED_ANSWER` on an answer it refuses.
      A header in another form is left out. The CTO decides.
      *CTO call, 2026-12-08: as built.*

## Open in PT-11a4b — what the token checks leave open

- [x] **TK1 passes on its list alone.** On `google` the account is
      asked, then a list under `g1-checks/` is sent with the token;
      the line passes when the list returns (it returns on `200`
      alone), and no token is its `STORAGE_CREDENTIAL_UNAVAILABLE`
      error. `account` (`vtv-web-run`, `other` or `unanswered`) is
      printed and decides nothing: S18 adds the fact, not a rule, and
      G1-47 reads it by hand. On the emulator the list is sent, the
      account is not asked, and the line is `not-measurable`. Two
      departures: S18 names two words, `vtv-web-run` and `other`, and
      TK1 adds `unanswered` for an email not answered (S18's two would
      print it `other`); and plan section 4.6 makes TK1 the first
      storage call's result, where TK1 sends its own list. The CTO
      decides.
      *CTO call, 2026-12-08: as built; both departures stand.*
- [x] **TK2 is `observed` when its scopes are not answered.** F6
      reads the scopes as `not-measurable` when their path does not
      answer; TK2 prints that as `scopes: "not-measurable"` beside
      `expiresInSeconds`, the held token's time left, and the line
      stays `observed`. Answered scopes print
      as three booleans (`readWrite`, `fullControl`, `cloudPlatform`)
      and a count of others. No token is the line's
      `STORAGE_CREDENTIAL_UNAVAILABLE` error, which exits 1. The CTO
      decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The account's name is a second function.** The plan's
      function returns the lifetime and scopes alone; S18's email is
      asked by `metadataAccountIs` beside it in `access-token.ts`, and
      C-3's closed set grows by `tokenFacts` and `accountIs`, which ask
      nothing off Google's origin. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **TK3 reads resolv.conf(5)'s rules, and never errs.** The last
      `search` or `domain` line gives `searchDomains`; the last
      `ndots` gives `ndots`, 1 when none and capped at 15 as the page
      says; `searchFirst` is `ndots` above 2 with a name to try, as
      `metadata.google.internal` has two dots. A file it cannot read
      prints `file: false`, `observed`, not an `error`. It is
      `observed` on the emulator too, reading the machine's file. One
      rule is left out: with no `search` or `domain` line the resolver
      tries the hostname's domain, which TK3 does not count, so G1
      reads `searchFirst` false as "no listed name". The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The stand-in's email is `vtv-web-run@rd11.test`.** So
      PT-11a6's run will print TK1 `account: "vtv-web-run"`, and TK2
      `expiresInSeconds: 3600` with `scopes: "not-measurable"`, since
      the stand-in still answers no scopes. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **No PT-11 PR has added a `CHANGELOG.md` entry.** Section 2 of
      the decisions says every PR adds one; no merged PT-11 PR of the
      a or b line did, nor does PT-11a4b, and `CHANGELOG.md` was last
      changed in GS-9b-2. The CTO decides.
      *CTO call, 2026-12-08: no PT PR adds one; the api-changes files
      and migration notes are the change record.*
- [x] **The code came to 579 lines, past the ~500.** Files outside
      Markdown are 579 changed lines (595 with `tests/README.md`), the
      stand-in's test 93; no seam was used: TK3 and TK4 apart save
      about 120. With the documents the PR was about 795, under 800,
      before the CTO's calls. The CTO decides.
      *CTO call, 2026-12-08: the size stands; PT-11a5 keeps the rule.*

## Open in PT-11a5 — what the check image and its job leave open

- [x] **The bundle's other origins are printed, not refused.** S2
      asks that the bundle name only the storage and metadata origins.
      Of Google's domains the job requires exactly five names
      (ADR-0227 Decision 4); it prints the rest: JSON Schema ids,
      links in comments and error texts (Google's `google.aip.dev`
      among them), and `https://api.wavespeed.ai/api/v3`, a default of
      `@app/shared`'s settings schema that the gate's import brings
      in. Pinning the printed list would
      fail the job on any new origin until reviewed. The CTO decides.
      *CTO call, 2026-12-08: as built. The token goes only to the
      adapter's constant origin (S4), so another origin in the bundle
      carries no credential; G1 reads the printed list.*
- [x] **Three of Google's names are no origin.** `www.googleapis.com`
      is written only as the scopes' prefix TK2 compares;
      `googleapis.com` and `.googleapis.com` are `isGoogleApiAddress`,
      the settings' rule that refuses Google's API domain. S2's "no
      other `googleapis.com` host" is read as no other host. The CTO
      decides.
      *CTO call, 2026-12-08: as built.*
- [x] **No `ca-certificates` in the image.** Node.js's own roots
      verify `storage.googleapis.com`, and the metadata server is
      plain HTTP; the ops image keeps the package for Prisma's
      engine. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **A stray failure exits at once.** The entry's handler prints
      the crash line and exits 1 without CL1, so that run's objects
      under `g1-checks/<run>/` stay for the next CL0 to count and
      G1-53's rule to remove. The CTO decides.
      *CTO call, 2026-12-08: as built; CL0 and G1-53 clear the rest.*
- [x] **A read-only run needs a `/tmp` of its own.** WF1 writes under
      the system's temporary folder. The image's `/tmp` is root's,
      mode 1777, so user 1000 writes there on a writable root, as
      Cloud Run's (inferred). PT-11a6's run with the web's three flags
      has `--read-only`, so it needs a writable `/tmp`, such as
      `--tmpfs /tmp`, which the decisions do not name. The CTO decides.
      *CTO call, 2026-12-08: PT-11a6's run is to add `--tmpfs /tmp`.*
- [x] **A set proxy would stop the bundle.** esbuild's ESM bundle
      cannot `require` a Node.js module at run time; gaxios's proxy
      agent and `debug` do, reached only through a proxy setting,
      which the image refuses to bake (inferred: an emulator run of
      the bundle sent every check's requests). PT-11a6's run is the
      first on Google's path. The CTO decides.
      *CTO call, 2026-12-08: as built; PT-11a6's run is the proof.*
      *Amended in PT-11a6: the run sets no proxy; on the build
      machine every check's requests reached the stand-ins, and CI's
      run is the proof on GitHub's runner.*
- [x] **The build stage was not run on the build machine.** Its proxy
      re-signs TLS, which corepack in the stage refuses; the image's
      own stage was built from its lines with the same bundle, and
      the scanners' blob host was refused, so the build and the scan
      first run whole in CI. The CTO decides.
      *CTO call, 2026-12-08: accepted; this PR merges only on a green
      `checks-image` run.*
- [x] **PT-11a7's ADR number.** The decisions' section 4 has V44 and
      V45 cite ADR-0227's answer lines; ADR-0227 is this PR's, so
      PT-11a7's ADR takes the next free number and its entries cite
      that one. The CTO decides.
      *CTO call, 2026-12-08: PT-11a7 takes the next free number at its
      merge, and V44 and V45 cite that one.*
- [x] **C-7's allow-list misses two places.** `checks-image`'s S11
      step names `FIRST_DEPLOYMENT_CHECK_TARGET`, and
      `container-images.test.ts` pins it and the refusal runs. PT-11a6's
      guard is to allow both or match them by another rule. The CTO
      decides.
      *CTO call, 2026-12-08: PT-11a6's guard is to allow both by name.*
      *Amended in PT-11a6: built; the guard allows both by name.*
- [x] **The runner still exits 0 on an empty list** (PT-11a1's item).
      The entry gives it `FIRST_DEPLOYMENT_CHECKS`, twenty-seven, as
      `runner.test.ts` asserts; the runner itself refuses none. The
      CTO decides.
      *CTO call, 2026-12-08: as built; the entry always passes the list,
      and PT-11a1's item closes with this one.*

## Open in PT-11a6 — what the stand-in run and the name guard leave open

- [x] **The emulator's external URL changes no answer the run
      reads.** C-6 names the setting. On fake-gcs-server 1.56.1 it
      names the `mediaLink` and `selfLink` of an object's record:
      unset, the server's own address (`https://0.0.0.0:443` with
      this job's settings), set, the origin set, so the name is read
      (measured in review; the first measurement read the flag's help
      wrongly as defaulting to Google's origin). No code of ours reads
      either link; a resumable upload's `Location` follows the origin
      asked whatever the setting, and the check table was identical
      with another origin set. The session rule is not loosened. The
      CTO decides.
      *CTO call, 2026-12-08: as built; it stays set, as C-6 names it.*
- [x] **The stand-in run prints `cloud-run-job`, not `other`.**
      Decisions' a6 line expects the run to show `runtime: other`;
      as C-2 reads, a `google` start opens only with
      `CLOUD_RUN_JOB=vtv-checks-job`, and `runtimeOf` then answers
      `cloud-run-job`, so the table and its test hold that on every
      line. No other result is possible without a gate change, which
      is not made here (see "The a6 stand-in run cannot print
      `runtime: other`"). The CTO decides.
      *CTO call, 2026-12-08: as built (see the item it points to).*
- [x] **LP1's fail is read as F1's.** F1 names WF2, RP3, RP6 and
      LP2; LP1 fails too, on the emulator's missing IAM endpoint
      (ADR-0156), the same lack F1 gives for LP2. The table expects
      it as a fifth fail. The CTO decides.
      *CTO call, 2026-12-08: as built; LP1 is a fifth expected fail.*
- [x] **Two step limits, copied.** The build takes `checks-image`'s
      own build step's 15 minutes and the run the migrations' 5, an
      image run in the foreground on `rd11-int` the same way; no new
      value. The run took under 2 seconds on the build machine. The
      CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The table holds outcomes, not facts.** Each line's check,
      target, runtime and outcome is compared, then the summary; the
      facts are printed for review, since SR2's byte offsets vary
      from run to run. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The token's asks are counted at least once.** The build
      machine's run asked it three times (views, probe and TK2), the
      email and the scopes once each; the web app may renew its own
      token in the window, so the step requires one token or more and
      every line to be one of the three paths. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The run comes before the browser.** It runs after the
      server's log is read and before the provisioning role, in the
      web app's bucket; CL1 deletes its keys (`left: 0`) before the
      browser starts, and a run that leaves any fails the step. The
      CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The name guard reads no document.** C-7 says "anywhere"; the
      guard skips Markdown, where ADRs, `TODO.md` and the change
      records name the switch and nothing can set it, and reads
      tracked and untracked files by `git grep`, not ignored ones.
      PT-11a7 adds `vtv-checks-job`'s env to its list. The CTO
      decides.
      *CTO call, 2026-12-08: as built; PT-11a7 adds the job's env.*
      *Amended in PT-11a7: added, with `jobs.json` and the plan
      fixture beside `jobs.tf` ("Open in PT-11a7").*

## Open in PT-11b2 — what `production-mode` over TLS leaves open

- [x] **The ops role's connections are read in the server's log.**
      `pg_stat_ssl` holds live backends only, and the ops command's
      runs end with the browser step. Both servers set
      `log_connections=on`; the step counts the ops role's
      `connection authorized` lines, three or more (the spec runs it
      three times), and requires each to say `SSL enabled (`, the
      facts `pg_stat_ssl` holds. The web app's live backends are read
      in `pg_stat_ssl` before the outage and after it. The read before
      it assumes the web app's pool holds a backend then: the browser
      and sign-in limit steps' queries end seconds before it, and how
      long the pool keeps an idle one is not measured. If CI's first
      run shows no row, one readiness request before the read is the
      remedy. The CTO decides.
      *CTO call, 2026-12-08: as built: the server's log holds what
      `pg_stat_ssl` holds for a connection that has ended, and the web
      app's live read stands; if CI shows no row, the readiness request
      is added in this PR before merge.*
- [x] **The migration image reads its own row by another command.**
      `db execute --file` of a mounted SQL file that raises unless
      its own row says `ssl`, by the same image, entrypoint, address
      and authority, as `migrate status` already is. The `migrate
      deploy` runs are encrypted because the server's file refuses
      plain TCP, which the step asserts; their row is not read. The
      CTO decides.
      *CTO call, 2026-12-08: as built: the own read proves the image's
      encryption by the same address, and the server's `hostssl`-only
      file proves the deploy runs could not go plain.*
- [x] **The waits and limits are copied.** The other server waits as
      the job's database does, `ready` 30 tries a second apart: C-12's
      every 5 s for 20 tries are the `database` job's own, where
      PT-11b1 used them. The second web app waits as the first start
      does, 30 tries a second apart. Both new steps take the
      migrations' 5 minutes, image runs the same way. On the build
      machine the refusal step took about 3 s; the read step's time
      was not recorded. C-12 names b1's second server; if the CTO
      reads it as naming this one too, the 30 tries a second apart go
      to the owner before merge, as C-12 says. The CTO decides.
      *CTO call, 2026-12-08: as built: C-12 names b1's second server in
      the `database` job; its rule is the job's own values, and these
      are `production-mode`'s own, copied, so no new value goes to the
      owner.*
- [x] **The other server mirrors the database but for its leaf.** Same
      image, user, password, database and name, so a client that did
      not verify would be let in: the migrations would apply, and the
      step fails there (measured by giving it the job's own leaf). The
      web app's database probe would pass and log no P1011, which the
      step requires; its readiness answers 503 on `rd11-other` either
      way, as its storage probe cannot reach the emulator there (not
      measured: the mutation stops at the migrations). The ops role
      exists on the job's server alone, so its run there is read by
      P1011, not P1000. The CTO decides.
      *CTO call, 2026-12-08: as built: the servers' settings differ by
      the leaf alone, so the P1011 each run must give can come only from
      verification; readiness's 503 there is asserted but is not the
      proof: the database probe's P1011 line is.*
- [x] **The ops command and the web app give P1011 alone.** Prisma
      also gives P1011 for a missing `sslcert` file (measured: "cert
      file not found"); only the migrations' line keeps OpenSSL's
      reason, `unable to get local issuer certificate`. The ops line
      (ADR-0205) and the readiness log carry the code alone. Each
      image mounts the authority by the flags with which it reaches
      the job's own server, held word for word. The CTO decides.
      *CTO call, 2026-12-08: as built: the migrations' line carries
      OpenSSL's reason, and each image's mount is held word for word, so
      a missing file is not what the other two runs see.*
- [x] **The runner's `psql` verifies the authority, not the name.**
      The provisioning role's step dials the loopback publish,
      `127.0.0.1`, which the leaf does not name, so it sets
      `PGSSLMODE=verify-ca` with this run's authority. The runner is
      no deployed image. The CTO decides.
      *CTO call, 2026-12-08: as built: the runner is no deployed image
      and dials an address the leaf does not name; `verify-ca` still
      refuses another authority.*
- [x] **The plain connection is tried on the server's own loopback.**
      `psql` in the database's container with `sslmode=disable` over
      `127.0.0.1`, refused by the file's `no encryption`; no other
      container tries one. The CTO decides.
      *CTO call, 2026-12-08: as built: one plain try on the server's own
      loopback proves the file refuses plain TCP; the images' addresses
      are held by the pins.*

## Open in PT-11b3 — what the production address rule leaves open

- [x] **Where the form check lives.** The decisions name an offline
      command and no place. It is `check-database-address.ts` in
      `apps/ops/src/bin/`, the `@app/ops` script of that name, run
      from a checkout with the address on standard input; it is not
      in the ops image, which runs one command (ADR-0206 Decision 1).
      The CTO decides.
      *CTO call, 2026-12-08: as built: an offline check belongs beside
      the person who writes the secret, not in the one-command image.*
- [x] **The form check says `ok` or `refused` alone.** As S7 says, it
      never names the failed condition; the start lines do. Exit 0 or
      1; any argument exits 2 with a fixed line and checks nothing, so
      an address typed as one is not read; empty input or more than
      one line is refused, since the URL parser drops a line break
      inside an address. That holds for the script: `pnpm run` (and
      `pnpm exec`) repeat any argument in their banner or failure
      line, so the address goes on standard input alone, from a pipe;
      PT-11b8's release step names that, or runs the script with
      `apps/ops/node_modules/.bin/tsx` directly. The CTO decides.
      *CTO call, 2026-12-08: as built: PT-11b8's release step pipes the
      address on standard input from its source and never types it as an
      argument.*
- [x] **The form check reads a terminal too.** It reads standard
      input whether or not it is a terminal, so an address typed or
      pasted there is shown on the screen and kept in the scrollback.
      S7 pictures a piped secret. Refusing a terminal (exit 2, a fixed
      line) or leaving it to PT-11b8's step to name a pipe from the
      secret's source is open. The CTO decides.
      *CTO call, 2026-12-08: as built, no new refusal: PT-11b8's step
      names a pipe from the secret's source, so nothing is typed; a
      terminal refusal would be a rule with no measured need.*
- [x] **Values are compared exactly.** `sslmode` must be `require`
      and `sslaccept` `strict`, in lower case: `STRICT`, which Prisma
      reads as strict (F9h), is refused, and `REQUIRE` is not
      measured. Values are read decoded, as `sslcert`'s `%2F` must be
      (F6), so `requir%65` passes. The CTO decides.
      *CTO call, 2026-12-08: as built: we write the deployed address, so
      the exact lower-case form costs nothing and refuses what was not
      measured.*
- [x] **An encoded key name is a variant.** C-10 names case variants;
      the rule also refuses a key of the five spelt with a percent
      escape (`ssl%6Dode`), as what Prisma reads of one is not
      measured. Other `ssl` keys, such as `sslrootcert`, which
      Prisma's page does not name, are not read; `sslidentity` and
      `sslpassword` once pass. The CTO decides.
      *CTO call, 2026-12-08: as built: refusing what was not measured is
      the safe side; the keys the rule does not read are not ones that
      loosen verification.*
- [x] **The rule reads a set address.** An unset one is refused as
      before by the web app's start check and the ops command; the
      schema does not refuse a production worker with none, as before
      (its image runs no Node.js, ADR-0151 Decision 4). The CTO
      decides.
      *CTO call, 2026-12-08: as built: an unset address keeps its
      existing refusals; the worker's image runs no Node.js.*
      *Amended in PT-14a2: the worker's start file now runs its start
      check (ADR-0237), which refuses a production start with no
      address as `DATABASE_URL_UNSET`. Its image still holds none of
      the worker's code (ADR-0176 Decision 1) and refuses every start
      by default (ADR-0151 Decision 4), so nothing deployed changes.*
- [x] **The stand-in `sslcert` is the image's own CA bundle.**
      `web-image` and `ops-image` name the bundle each Dockerfile
      tests exists, `/etc/ssl/certs/ca-certificates.crt`, so
      Prisma still dials port 1 and the steps keep P1001; a missing
      file is refused before any dial ("cert file not found",
      measured locally). The web image runs no refused start of its
      own; `checkWebStart`'s test holds it. The CTO decides.
      *CTO call, 2026-12-08: as built: the bundle exists in each image
      and keeps the steps' P1001; CI's run of both image jobs is the
      proof, and merge waits on it.*
- [x] **The two other ops commands have no start check.**
      `export-unit-purchases` and `cancel-unit-purchase` open the
      database through Prisma with neither this rule nor the
      trust-widening one; C-10 names only the ops command, and
      ADR-0210 gives them no production image. When either gets a
      production image or job, it applies `databaseTlsProblems` as
      `provision-subscription` does. The CTO decides.
      *CTO call, 2026-12-08: as built: the rule follows either command
      into its first production image or job, in that milestone.*
- [x] **A local run of the ops image needs a database over TLS.** The
      image sets `NODE_ENV=production`, so local setup section 9's
      run against a development database exits 4 unless that
      database serves TLS, its CA file is mounted read-only and the
      address names it with the three parameters. Whether a local run
      keeps that form or gets another is open. The CTO decides.
      *CTO call, 2026-12-08: as built: local setup section 9 keeps its
      form with the amendment; a development database over TLS is the
      local run's to set up, and no other form is added.*

## Open in PT-11b4 — what the CA's secret and readers leave open

- [x] **P8 line 5 admits the CA.** The decisions name P2, P6 and P12;
      P8 refused the ops account anything but reading its own secret
      (ADR-0220, "Built in PT-10a12b"). The ops account must read the
      CA to verify its server, so P8 now admits reading
      `database-server-ca` too, by the accessor role as the one
      member, and refuses anything else as before (ADR-0228
      Decision 5). The CTO decides.
      *CTO call, 2026-12-08: as built: the ops command dials the
      database and must verify it; reading a public certificate by the
      accessor role alone is the narrowest grant that does, and ADR-0228
      Decision 5 records it.*
- [x] **One resource for the three readers.** The readers are
      `google_secret_manager_secret_iam_member.database_server_ca`,
      keyed `migrate`, `ops` and `web`, so the existing bindings keep
      their addresses and the web's for-each keeps its seven; adding
      the CA to the web's set and two single bindings would be the
      other way. The CTO decides.
      *CTO call, 2026-12-08: as built: existing addresses stay put, so
      no binding is destroyed and made again at apply.*
- [x] **P6 makes every account of `iam.json` read the CA.** A later
      account, such as PT-14b's worker account, is then refused until
      it reads the CA too, whether or not it connects to the
      database. Narrowing the rule to the accounts that run a
      database client is that milestone's. The CTO decides.
      *CTO call, 2026-12-08: as built: today `iam.json` holds exactly
      the three accounts; the milestone that adds a fourth narrows the
      rule to database clients if that account is not one.*
- [x] **The CA's name is a constant of the engine.** `SERVER_CA` in
      `check-plan.ts` names `database-server-ca`; `secrets.json`
      keeps its list alone. A test holds the name in `secrets.json`,
      `iam.json`, `inputs.json`, the fixture file and the code. The
      CTO decides.
      *CTO call, 2026-12-08: as built: one name, held in every list by a
      test, is enough until a second such secret exists.*
- [x] **P12 requires the version's key before anything reads it.**
      With `--real` a map without `database-server-ca` is refused,
      though no resource reads the number before PT-11b5; the first
      apply's input file must already give the key a number in its
      validated form, as for the other nine, and the real number
      follows step 5, so step 5's order is PT-11b8's to write. The CTO
      decides.
      *CTO call, 2026-12-08: as built: the key's place in the validated
      form costs nothing before PT-11b5, and PT-11b8 writes step 5's
      order.*
- [x] **No OpenTofu ran on the build machine.** The fixture's
      container and readers are written by hand as the offline plan
      writes the other bindings, and the fragment `ca-fourth-reader`
      is first planned in CI, which must refuse it by P6 alone. Merge
      waits on a green `infrastructure` job. The CTO decides.
      *CTO call, 2026-12-08: as built: CI's `infrastructure` job is the
      first plan, and merge waits on it green.*

## Open in PT-11b5 — what the CA's volume and mount leave open

- [x] **The directory and the file's name.** The CA is mounted at
      `/database-server-ca`, its one file `server-ca.pem`, so each
      address's `sslcert` is `/database-server-ca/server-ca.pem`, an
      absolute path as PT-11b3's rule requires. No Dockerfile of ours
      makes that directory and the images' Debian base has none at its
      root (inferred: no image was built here), so the mount hides
      nothing; Cloud Run refuses `/dev`, `/proc` and `/sys` (inferred:
      Google's Cloud Run secrets page, not checked here). CI's
      stand-in path `/run/rd11/ca.pem` stays CI's. The CTO decides.
      *CTO call, 2026-12-08: as built.
      `/database-server-ca/server-ca.pem` is the fixed path PT-11b8's
      step 5 writes into each address; CI keeps its own stand-in path.*
- [x] **Mode 292, octal 0444, for the volume and the item.** Both are
      written, so no provider default sets the mode. 0444 lets every
      user read the file and none write or run it; the images run as
      user 1000, and Cloud Run sets no owner or group a narrower mode
      could name (inferred), so 0400 or 0440 could leave the file
      unreadable. P3 requires exactly 292: wider is refused (F18), and
      narrower too. The certificate is public. 0444 is also the
      documented default of `default_mode` for a Cloud Run secret
      volume (inferred: the provider's and API's documentation, not
      checked here), so writing it pins the mode and narrows nothing
      past the platform's own default. The CTO decides.
      *CTO call, 2026-12-08: as built. The certificate is public, so
      read-only for everyone (0444) is enough, and a narrower mode could
      leave the file unreadable to user 1000; P3 pins exactly 292 both
      ways.*
- [x] **P3 requires the volume, not only admits it.** The web service
      and both jobs are refused without the CA's volume and mount, so a
      reader cannot lose it unseen. The three are named by address in
      the engine (`CA_MOUNTED`), not by `jobs.json`, so a job added to
      that list later, such as PT-11a7's check job with no secret,
      keeps the old refusal of any volume. The sidecar's mounts stay
      P9's. The CTO decides.
      *CTO call, 2026-12-08: as built. Requiring the volume on the three
      readers keeps a lost mount from passing unseen; PT-11a7's check
      job, which reads no secret, keeps the plain refusal of any
      volume.*
- [x] **One exact form, written and planned.** The engine compares
      the written blocks to one form, each value a constant or the
      one reference, and the planned blocks to one form with the other
      volume kinds empty; a provider that plans a new field in them is
      refused until the engine names it, failing closed. The planned
      version must be a positive whole number, as P14 holds the
      environment's secrets; the written reference ties it to
      `secret_versions`. The CTO decides.
      *CTO call, 2026-12-08: as built. One exact form fails closed; if
      CI's first plan writes a field differently, the engine's form is
      corrected to the plan in this PR, never loosened to accept any
      value.*
- [x] **No negative fragment for F18.** CI plans a fragment as a new
      file in a copy of the root, so it can only declare a new
      resource, and the preflight refuses an override file. A wider
      mode, a second item, a `sub_path`, a second volume or the bucket
      can only be written on a new Cloud Run service or job, which P1
      also refuses (not the listed one), and CI requires the one rule
      alone. Each case is the policy suite's instead, written and
      planned, as PT-10a12's sandbox and volume cases were. A writable
      mount has no field to write: the suite holds the schema's mount
      fields as `name`, `mount_path` and `sub_path`, and no `read_only`
      on a secret volume. PT-11a8's fragments on the check job meet the
      same limit. A fragment form that replaces a root file would need
      a CI change and its own decision. The CTO decides.
      *CTO call, 2026-12-08: as built. The policy suite's written and
      planned cases stand in for F18's fragments, as PT-10a12's did; no
      CI change for a new fragment form. PT-11a8 meets the same limit.*
- [x] **No OpenTofu ran on the build machine.** The fixture's volumes
      and mounts are written by hand as the offline plan writes the
      other blocks; CI's `infrastructure` job, with `tofu fmt` and
      `validate`, is their first plan. Merge waits on it green. The
      CTO decides.
      *CTO call, 2026-12-08: as built. Merge waits on CI's
      `infrastructure` job green, the first plan of the volumes and
      mounts.*

## Open in PT-11b6 — what the server CA mode leaves open

- [x] **The mode's values are not in the pinned schema.** Provider
      8.12.0's schema gives `server_ca_mode` as an optional, computed
      string and names no allowed values; `GOOGLE_MANAGED_CAS_CA`,
      `GOOGLE_MANAGED_INTERNAL_CA` and `CUSTOMER_MANAGED_CAS_CA` come
      from Google's pages as the plan's research read them (inferred,
      not checked here). Whether the provider checks the value before
      the API does is not known; CI's `infrastructure` job is the
      first plan of it. The CTO decides.
      *CTO call, 2026-12-08: as built. The three values are Google's as
      the research read them; CI's first plan, with `validate`, shows
      whether the provider takes the value, and a refusal there is fixed
      in this PR before merge.*
- [x] **P15 refuses a CA pool.** The brief said to leave
      `server_ca_pool` unset, as it serves the customer's own CA mode
      alone. It is unwritten, and P15 also refuses it written or
      planned set, beside Private Service Connect, so a pool cannot
      sit beside the shared mode unseen. P15 counts a stored `""` as
      set, so a plan of the instance once it exists may show the pool
      as `""` and be refused: one of the values G1-09 measures. The
      CTO decides.
      *CTO call, 2026-12-08: as built. A pool belongs only to the
      customer's own CA mode, so refusing it keeps the instance on the
      shared CA alone; if G1-09's plan of the existing instance shows it
      stored as `""`, that reading decides then, as for P15's other
      stored values.*
- [x] **Custom names and certificate rotation stay unwritten.**
      `custom_subject_alternative_names` (the research lists custom
      names for the customer's own CA) and
      `server_certificate_rotation_mode` (optional, not computed, so
      planned null and Google's default applies; inferred) are not
      written and P15 does not read them. Whether a rotation mode
      should be written beside PT-11b8's yearly reading is open. The
      CTO decides.
      *CTO call, 2026-12-08: as built. Neither is written: custom names
      serve the customer's own CA alone, and the CA's yearly renewal is
      the deployer's reading at each release (PT-11b8, the owner's
      answer to Q2), with no rotation setting or timer added here.*
- [x] **No negative fragment.** A fragment is a new file in a copy of
      the root, so it can only add a resource; it cannot change the
      one instance's mode, and a second instance would test P15's
      count, not the mode. The mode's cases are the policy suite's,
      written and planned, as PT-10a12's and PT-11b5's were. The CTO
      decides.
      *CTO call, 2026-12-08: as built. The policy suite's written and
      planned cases stand in for a fragment, as PT-10a12's and PT-11b5's
      did.*
- [x] **No OpenTofu ran on the build machine.** The fixture's mode is
      written by hand as the offline plan writes the other values;
      CI's `infrastructure` job, with `tofu fmt` and `validate`, is
      its first plan. Merge waits on it green. The CTO decides.
      *CTO call, 2026-12-08: as built. Merge waits on CI's
      `infrastructure` job green, the first plan of the mode.*

## Open in PT-11b6b — what the database's private name leaves open

- [ ] **The record's TTL is the owner's, and none is written.** In
      provider 8.12.0's source `ttl` is optional, with no default and
      not computed, so the code writes none and it is planned null.
      P7 lists it as a time field with no entry, so any TTL written or
      planned is refused until the owner gives a value and it enters
      `approved-values.json`. No owner-approved value applies, and
      Google's server CA page names none; Cloud DNS's own record-set
      reference was not read here, so whether it requires a TTL or
      sets a default is not known, and G1 or the owner's answer
      settles it. The first apply plans none. If Cloud DNS refuses a
      record with no TTL, that apply stops at the record, before any
      address dials the name. If it stores a default, the provider's
      read sets `ttl` from it (`ttl` is optional, not computed), so
      every later plan shows an in-place change back to none, which P7
      passes as planned null and G1-05's "next plan shows no change"
      kind of check would catch. The owner's value removes both risks.
      The owner decides.
- [x] **The two types' schema was read from the provider's source.**
      OpenTofu is not on the build machine, so `schema-good.json` and
      `schema-fields.json` hold the zone and the record as read from
      `resource_dns_managed_zone.go`, `resource_dns_record_set.go`
      and `DeletionPolicySchemaEntry` at the provider's tag v8.12.0,
      not cut from an offline schema. CI's `infrastructure` job reads
      the pinned provider's own schema, and P7 refuses any field
      missing either way, so a wrong list fails CI, never passes; a
      difference is corrected to CI's list in this PR before merge.
      The CTO decides.
      *CTO call, 2026-12-08: as built. A difference from CI's pinned
      schema fails CI and is corrected to it in this PR; the written
      references in `plan-good.json` are by hand too, and CI's first
      plan confirms them the same way.*
- [x] **The zone's name is chosen by Google's suffix.** `dns_name` is
      the one entry of the instance's `dns_names` ending
      `.sql-psa.goog.`, Google's documented form for private services
      access (`configure-ssl-instance`, read 2026-12-08); the
      singular `dns_name` and the entries' `connection_type` and
      `dns_scope` values are not read (not checked here). None or two
      such entries fail the apply in `one()`. The zone holds that one
      name alone, so it shadows no other `sql-psa.goog.` name in the
      network; whether Google wants a wider zone is not known
      (inferred). G1-54 reads the instance's names. The CTO decides.
      *CTO call, 2026-12-08: as built. Google's documented private
      services access form is the name a strict address dials; G1-54
      reads the instance's names, and a wider zone is not added without
      a reason found there.*
- [x] **Both always exist, with no count.** The instance has no count
      (`database.tf`), so the zone and the record are planned with
      `workloads` on and off and come with G1's first apply, Cloud DNS
      enabled at bootstrap step 2. The CTO decides.
      *CTO call, 2026-12-08: as built. The zone and the record come with
      the instance, whatever `workloads` is.*
- [x] **P15 holds them; no new rule.** The name exists only for the
      database, so P15 holds both in `privateName` and its text names
      them. P13 reads them as global by its text alone: its code
      gates Compute types, and Cloud DNS keeps the zone, the name and
      the private IP with no place, no customer data among them. The
      CTO decides.
      *CTO call, 2026-12-08: as built. P15 holds everything of the
      database; no new rule id.*
- [x] **What P15 reads of the zone.** The written references are
      pinned exactly: the zone's name from the instance's `dns_names`,
      its network the one network's `id`, and the record's zone, name
      and data the zone's `name`, its `dns_name` and the instance's
      `private_ip_address`; the planned record's address is compared
      with the instance's planned private IP once both are known.
      DNSSEC and logging are refused
      when written only: Google computes both, and a plan with state
      may report them. `deletion_policy` and `force_destroy` stay at
      the provider's defaults (`DELETE`, `false`; not-time), so an
      apply may remove the zone or the record; a later apply makes
      them again (inferred). Whether either should be `PREVENT` is
      open. The CTO decides.
      *CTO call, 2026-12-08: as built. Losing the zone stops name
      resolution, but nothing in the code removes it and a plan that
      would shows the deletion at review; `PREVENT` is not written.
      Pinning each reference and comparing the planned address keeps the
      record to the instance's private IP alone.*
- [x] **Two fragments, and the iterator's reference.** `public-dns-zone`
      and `second-dns-record` each add a resource P15 alone refuses;
      the policy suite plays each. The written `dns_name` is read
      from its references, which the for expression's iterator does
      not join (inferred); if CI's plan lists one, P15 refuses the
      good plan and the rule or the code is corrected in this PR. No
      OpenTofu ran, so merge waits on CI's `infrastructure` job green.
      The CTO decides.
      *CTO call, 2026-12-08: as built. Merge waits on CI's
      `infrastructure` job green, the first plan of both fragments and
      of the iterator's references.*

## Open in PT-11a7 — what the check job as code leaves open

- [x] **P14 reads a new key, `plain`, from `jobs.json`.** The plan
      said `jobs.json` would carry the job "without new code", but
      P14 gave every job an empty list of plain names, so the job's
      two names would be refused. `jobs.json` gains `plain` (the
      check job's two names) and P14 reads it, as it reads the web
      container's from `web-env.json`. The migrate and ops jobs have
      none. The CTO decides.
      *CTO call, 2026-12-08: as built: one key read as `web-env.json` is
      read keeps the job's two names in the one list P14 holds.*
- [x] **No engine rule holds the two values.** P14 holds the names
      and that each is a plain value; the switch's value `google` and
      the bucket's name from `google_storage_bucket.content` are held
      by the word-for-word test of the job's block in `jobs.tf`, not
      by a rule, as the design names none. Another value would make
      the job refuse to start (ADR-0225's gate) or measure no bucket
      of ours. The CTO decides.
      *CTO call, 2026-12-08: as built: the word-for-word test holds the
      whole block, values included, and a wrong value fails closed: the
      gate refuses to start, or no bucket of ours is measured.*
- [x] **P1 refuses the input not planned as true or false.** Beside
      `workloads`'s same refusal; a plan missing the input is also
      refused by P12. The migrate and ops jobs are still counted then.
      The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **The C-7 guard allows three files for the job, not one.**
      C-7 names "the one env of `vtv-checks-job`"; the name is also
      in `jobs.json`, which lists the env for P14, and in the policy
      suite's plan fixture, which plans it. The guard holds `jobs.tf`
      to one line naming it, `jobs.json` to its one list and the
      fixture to its two lines, the job's planned env and its
      configuration's. The policy suite never spells the name; it
      reads it from `jobs.json`. The CTO decides.
      *CTO call, 2026-12-08: as built: each of the three files is pinned
      to its exact lines.*
- [x] **Names the design left open.** The job is in `jobs.tf` (C-7
      names that file), its container is `checks`, the bucket's name
      is written as the web container's, and the inputs' descriptions
      and the validation's message are as built. The CTO decides.
      *CTO call, 2026-12-08: as built.*
- [x] **OpenTofu writes an errored plan file.** With
      `environment = "production"` and the input on, the plan exits 1 with the
      validation's message, yet `-out` still writes a plan that
      `tofu show -json` reads with `errored: true` and no check job.
      Applying an errored plan is refused (inferred, not run here); a
      plan that exits 1 stops CI and the release step. The engine does
      not read `errored`; PT-11a8's P12 refuses production with the
      input on in real-plan mode either way. Whether the engine should
      refuse any plan marked `errored` is open. The CTO decides.
      *CTO call, 2026-12-08: as built, no engine read of `errored`: a
      plan that exits 1 stops CI and the release step before the engine
      runs, and PT-11a8's P12 refuses production with the input on under
      `--real`.*
      *Amended in PT-11a8: built; the offline errored plans of
      production with the input on, `workloads` on or off, are refused
      by P12.*
- [x] **A real plan with the input off still needs a real check
      image.** Until PT-11a8 admits zeros for `checks_image` while the
      job is not planned, P12 under `--real` refuses the fixture's
      digest of zeros whenever `workloads` is on. Building on it is
      PT-11a8's. The CTO decides.
      *CTO call, 2026-12-08: PT-11a8's, as the design says; no real plan
      is made before it merges.*
      *Amended in PT-11a8: built; zeros pass with the input off
      ("Open in PT-11a8").*
- [x] **The fixture leaves out one `for_each`.** Comparing the fixture
      with OpenTofu's offline plan of the same code, the only drift
      outside the fields the fixture omits by design is the CA
      readers' binding's `for_each_expression`, absent from the
      fixture since PT-11b4. No rule reads that binding's `for_each`,
      so nothing passes because of it; it is left as it is here, not
      this milestone's. The CTO decides.
      *CTO call, 2026-12-08: as built: no rule reads that binding's
      `for_each`; the fixture is corrected to the real plan when a rule
      does.*
- [x] **The engine refused the plan that removes the job.** The
      design's step 8b plan, the input off and the job planned `delete`
      alone, was refused under `--real` by the engine this PR first
      wrote: P1 counted the delete as a job planned with the input off,
      and P6 and P7 read its empty planned values as a job with no
      account, retries or timeout. The release procedure applies no plan
      the engine refuses, and `deletion_protection = false` only keeps
      OpenTofu's own guard from stopping it. Whether P1, P6 and P7
      should pass a delete-only change of the check job alone was put to
      the CTO before PT-11a9 writes step 8b.
      *CTO call, 2026-12-08: changed in this PR: the engine passes a
      delete-only change of the check job alone while the input is
      planned off, so step 8b's plan passes; a delete with the input on,
      a replacement, and every other resource's delete are refused or
      handled as before, each held by a policy-suite case.*

## Open in PT-11a8 — what the check job's engine rules leave open

- [x] **P1 holds `vpc_access`, written and planned.** The design names
      "the engine's refusal" and the security review the jobs' shape,
      which is P1's; P1 refuses any planned `vpc_access` block on the
      check job, an egress setting alone included, and one written in
      the configuration, at the address it is on. If G1 shows the
      checks need it, that goes back to the CTO by a new ADR (S2).
      The CTO decides.
      *CTO call, 2026-12-08: as built: the job needs no path to the
      database's network, and S2 stands; a need G1 shows comes back by a
      new ADR.*
- [x] **A `vpc_access` block unknown at plan time is not read.** P1
      reads the written `expressions` and the planned `after`, never
      `after_unknown`: a `dynamic "vpc_access"` block whose `for_each`
      is unknown at plan time would be in neither (a known `for_each`
      is caught as planned). Nothing in the engine reads `dynamic`
      blocks. Whether P1 also refuses one in `after_unknown`, failing
      closed, is a later milestone's (review of PT-11a8). The CTO
      decides.
      *CTO call, 2026-12-08: as built, nothing added: the preflight
      refuses every `dynamic` block before anything is planned (ADR-0215
      Decision 7), so a `vpc_access` block is always written, and P1
      reads it there; an `after_unknown` read would guard a path the
      preflight already closes.*
- [x] **The zeros are P12's, not P11's.** The plan places the zeros
      under P11, but P11 admits any digest by its form, and the
      refusal of a digest of one digit repeated is P12's under
      `--real` (ADR-0221 Decision 4). The check image's exception is
      built there, so its refusal prints as P12. ADR-0221 is not
      edited and no ADR is added (ADR-0230's "Not here"); the record
      is `docs/api-changes-pt-11a8.md`. The CTO decides.
      *CTO call, 2026-12-08: as built: the refusal stays where ADR-0221
      put it, and `docs/api-changes-pt-11a8.md` is the record.*
- [x] **"Not planned" is read as planned off.** Zeros in
      `checks_image` are admitted only with `workloads` or
      `first_deployment_checks` planned `false`; the input missing or
      not a bool keeps them refused (and P1 and P12 refuse the input
      itself). As ADR-0221's rule, any digest of one digit repeated is
      admitted, not only zeros, and every other fake value stays
      refused in that input. The CTO decides.
      *CTO call, 2026-12-08: as built: anything but a planned `false`
      keeps the zeros refused, failing closed.*
- [x] **The staging rule's reading.** Under `--real` alone, as the
      design says; CI's mode keeps the fixture's equality. It refuses
      the input planned exactly `true` unless `environment` is planned
      exactly `staging`, with `workloads` on or off, as the input's own
      validation does; a non-bool is left to P1 and P12's kind. The
      refusal names the input, never the environment's value. The CTO
      decides.
      *CTO call, 2026-12-08: as built.*
- [x] **No fragment.** The design listed fragments for a command, a
      secret, another account, `deletion_protection = true`,
      `vpc_access` and production with the input on. A fragment is a
      new file in a copy of the root and can only add a resource: a
      second job with `vpc_access` planned offline was refused by P1,
      P6, P7 and P11 together, not by one rule as CI requires, and
      production with the input on is refused by OpenTofu's validation
      before the engine runs, in CI's mode on the fixture's inputs. Each
      is a policy-suite case (the first four PT-11a7's). The CTO
      decides.
      *CTO call, 2026-12-08: as built: each is a policy-suite case, as
      PT-10a12's, PT-11b5's, PT-11b6's and PT-11a7's were.*
- [x] **Step 8b's input file may hold either digest.** With the input
      off the removal plan passes with G1's digest or with zeros
      (planned offline from a hand-written state holding the job
      alone; no apply ran). Which one step 8b names, and that the
      bootstrap's and production's files hold zeros, are PT-11a9's to
      write. The CTO decides.
      *CTO call, 2026-12-08: step 8b's input file holds zeros, as the
      bootstrap's and production's do, since no check image is planned
      after it; PT-11a9 writes it so.*

## Open in PT-12a1 — what the stamp check on upload writes leaves open

- [x] **`updateIfCurrent`'s stamp is optional.** The decisions name the
      four writes and the upload path's callers; analysis review's
      `READY` to `REJECTED` write shares `updateIfCurrent` and passes
      none, as no second attempt reaches `READY` (ADR-0231 Decision 1).
      The two admitted writes require it. A domain test holds that every
      write of the upload path passes the stamp of the row as it stands,
      since the type does not. Whether the review's write should pass
      the stamp of the row it read is not this milestone's. The CTO
      decides.
      *CTO call, 2026-12-09: it stands. The review's write keeps no
      stamp, as no second attempt reaches `READY`, and the domain test
      holds every write of the upload path to the stamp.*
- [x] **The helpers take the stamp as their own argument.** The
      rejection, quarantine and failure writes take it beside the row,
      as the first rejection (bytes past the declared size) writes from
      a row whose `updatedAt` it has already replaced; the callers'
      resetting of `updatedAt` is left as it was (ADR-0231 Decision 2).
      The CTO decides.
      *CTO call, 2026-12-09: it stands as built.*
- [x] **Two writes in one millisecond share a stamp.** The column is
      `timestamp(3)`, written from the web host's clock by Prisma. A
      revival comes at least the abandonment's age after the old
      request's last write (C-1), so its two attempts never share one;
      the database test asserts its own premise, that the new attempt's
      stamp differs from the old one's. A Retry of a pending photo can
      share the millisecond of the write before it, and the request it
      races then wins, as before (ADR-0231 Decision 3). The CTO
      decides.
      *CTO call, 2026-12-09: accepted. A revival comes at least the
      owner's 15 minutes (Q1) after the old request's last write, and a
      pending photo's Retry racing in the same millisecond behaves as
      before.*
- [x] **The Retry revival is built here.** The decisions name its
      tests as the seam to PT-12a2 if the size ran over; they are two
      of the four cases in one table with the Complete revival, so they
      stay in PT-12a1. The CTO decides.
      *CTO call, 2026-12-09: they stay here, and the PR's size of about
      780 changed lines is accepted: about 100 of them are production
      code, the rest tests and docs.*

## Open in PT-12a2 — what ending uploads left unfinished leaves open

- [x] **An anti-join where C-4 says "joins `properties`".** The
      statement leaves a deleted Property's rows by `NOT EXISTS` a
      deleted Property of the row: with the inner join, a statement
      prepared on one connection moved to PostgreSQL's generic plan
      after five runs and probed every Property, 126 ms a run on an
      organization of 200,000 photos, against 4 to 6 ms (ADR-0232
      Decision 4). Forced onto a generic plan, the anti-join also took
      about 88 ms, so the gain relies on PostgreSQL keeping the custom
      plan. The rows it leaves are the same, since a photo's Property
      always exists. The CTO decides.
      *CTO call, 2026-12-09: accepted. The anti-join leaves the same
      rows as the join and is faster on the plan PostgreSQL keeps;
      ADR-0232 Decision 4 records both measurements.*
- [x] **The service's age is optional.** `AssetServiceDeps` takes
      `abandonAfterSeconds`; absent, nothing is ended. Only the web
      app's wiring passes it, from the setting, which always has the
      owner's default; the suites that do not exercise it pass none.
      The CTO decides.
      *CTO call, 2026-12-09: it stands as built.*
- [x] **No bound on how many rows one request ends.** The first upload
      request after the deploy, or after a long outage, ends every
      stale row of its organization, with one entry each, in its own
      transaction. The CTO decides.
      *CTO call, 2026-12-09: accepted. The rows are the organization's
      own stuck photos, ended once with one entry each.*
- [x] **Two lockers of the same photos.** A Property's deletion marks
      its photos in the order its update reads them, and this statement
      locks them in id order; where both hold several of the same rows,
      PostgreSQL may end one of them as a deadlock, failing that one
      request once. The CTO decides.
      *CTO call, 2026-12-09: accepted. PostgreSQL ends one of the two,
      that request answers an error once and may be sent again, and no
      row is changed by the one that ends.*
- [x] **The twin's audit failure.** The in-memory twin puts every row
      back when an entry cannot be written, but cannot take back the
      entries written before it; its test fails the first entry. The
      CTO decides.
      *CTO call, 2026-12-09: accepted. The database ends rows and writes
      entries in one transaction; the twin is a test double.*
- [x] **No counter reads `UPLOAD_ABANDONED`.** The warning is written
      on `component` `assets`, but none of PT-10b4's counters names its
      code, so no metric or alert sees it; one would be PT-10b's kind of
      work, with the owner's threshold. The CTO decides.
      *CTO call, 2026-12-09: it stands. No counter or alert reads the
      code before an owner's threshold is asked for one.*

## Open in PT-12a3 — what ending uploads left unfinished still leaves open

- [ ] **A page view does not end a stuck photo.** Only an upload link,
      completion or retry ends a photo left unfinished (C-2); the
      Property page, the review and video pages and the storage notices
      write nothing (ADR-0204 Decision 4, the owner's Q13); PT-12a3's
      page test shows it for the Property page and its storage notice.
      A photo past the age still reads `SCANNING` there and holds its
      place until the next upload request in its organization. The
      product owner decides.
- [ ] **The Units figure and the video start count a stuck photo.** The
      Units page's figure (`standing()`) and the video start's storage
      refusal (ADR-0203) read usage and end nothing, so a photo left
      unfinished counts toward both until the next upload request in its
      organization; the refusal has no production caller until G5. The
      product owner decides.
- [ ] **A throw in processing leaves a photo `PROCESSING`.** Storing the
      processed copies or the look-alike search (`findDuplicates`) can
      throw after the row is `PROCESSING` (`asset-service.ts`), and the
      owner's Q2 does not end that state, so the photo holds its place
      until deleted. Failing the photo on such a throw would free it.
      The product owner decides.
- [ ] **A `PROCESSING` photo's processed copies outlive it.** The copies
      are stored before the row records their keys, and deletion removes
      only the keys the row holds. A request still running discards
      them itself when its write loses (`discardUnreferencedDerivatives`
      in `asset-service.ts`), but a photo left `PROCESSING` by a request
      that stopped, then deleted, leaves them in storage. For the same
      reason the owner's Q2 does not end `PROCESSING`; covering it would
      also let a late write of an old request overwrite a retried
      photo's copies (C-7). The product owner decides.
- [x] **One request past Prisma's 5-second transaction.** `abandonStale`
      runs in an interactive transaction with Prisma's default limit of
      5 s. On a local PostgreSQL 16 (4 CPUs), one organization's 20,000
      stale rows took 1.3 to 1.5 s and 50,000 about 3.4 s (scratch runs,
      not committed). 100,000 took about 6 s and failed with `P2028`,
      ending nothing and writing no entry, and the next call failed the
      same way: somewhere between 50,000 and 100,000 here (about 80,000
      by straight-line estimate, not measured), every upload request in
      that organization would fail until those rows change some other
      way. Production's database may be slower. A bound on rows per
      request (left unbounded in "Open in PT-12a2"), a longer limit, or
      neither. The CTO decides.
      *CTO call, 2026-12-09: it stands, unbounded, with no longer limit.
      Only upload requests write the three states, and each first ends
      its organization's rows older than the age, so the rows one
      request finds were last written within about the age before the
      last upload request in that organization whose ending committed.
      Reaching the failing point, somewhere between 50,000 and 100,000
      rows here, needs that many photos in one organization started
      within that span, against the per-account upload limit
      (`RATE_LIMIT_UPLOAD`), and all left unfinished; production holds
      no rows from before PT-12a2. Past it, every upload request in that
      organization fails until those rows change some other way. A bound
      or a longer limit would be a new value for the owner; it is asked
      for only if this is ever seen.*
- [x] **POST Complete is tested through the web app against
      PostgreSQL.** The route test for a stale `SCANNING` photo runs in
      the database suite through `getPropertyServices()`, stubbing only
      the session, the environment and the limits' store, as the
      download route's suite does; the in-memory route suite
      (`tests/api/property-reach-routes.test.ts`) is unchanged. The CTO
      decides.
      *CTO call, 2026-12-09: accepted as built; the download route's
      suite is the precedent.*
- [x] **The page test runs on in-memory rows.** The database suite does
      not compile a page's JSX (`vitest.integration.config.ts` takes the
      base `test` block alone), so the Property page is rendered in its
      own test with the real `AssetService` and `StorageStandingService`
      over the in-memory twin, past the age: no abandonment is called,
      and the row and the audit log are unchanged. The CTO decides.
      *CTO call, 2026-12-09: accepted as built. The page calls the same
      services either way, and the database tests hold what the
      statement ends.*
- [x] **The age's edge in PostgreSQL.** A row exactly at the age cannot
      be set up, since the statement opens its own transaction after the
      row is aged; the database tests age rows 1 s past and 120 s under,
      and the twin's tests hold the edge itself. The two calls at once
      come from one client's pool, on two connections, not from two
      processes. The CTO decides.
      *CTO call, 2026-12-09: accepted as built. The twin holds the edge,
      and the database tests hold the clock, the zones and the locking.*

## Open in PT-12b1 — what limiting recovery code replacement leaves open

- [x] **The MFA key is checked before the count.** `mfaRoute` builds the
      MFA service before its handler runs, so without `MFA_SECRET_KEY`
      the route answers its 500 `CONFIGURATION_ERROR` and counts
      nothing; the decisions say only "counted before the service". The
      CTO decides.
      *CTO call, 2026-12-09: it stands. A missing key is the
      deployment's fault, not a member's request, and answers the same
      500 to every signed-in member; counting it would only spend
      members' attempts on an outage.*
- [x] **An account without MFA on is counted.** Its request reaches the
      hit and is then refused by the service: 403 `FORBIDDEN`, "Enter a
      code from your authenticator app first", for an account that never
      turned MFA on, or 422 `VALIDATION_FAILED`, "MFA is not turned on",
      for a sign-in that passed MFA and then turned it off. A failed
      request is counted under ADR-0173 Decision 3; a check before the
      count would read the factor first. The CTO decides.
      *CTO call, 2026-12-09: it stands. Counting before the service,
      failures included, is RD-8's rule (ADR-0173 Decision 3, C-8).
      Such an account has no codes to replace, and turning MFA on shows
      a fresh set without this route.*

## Open in PT-12b1b — what limiting storyboard composition leaves open

- [x] **The compose panel shows the refusal.** The panel showed its
      generic "The storyboard could not be composed. Try again." for any
      status it does not name, so a refused member would not have seen
      the wait. `mapComposeError` now shows a 429's own message, as the
      review page shows an analysis refusal (ADR-0173 Decision 7). The
      plan named no page change for compose; the alternative is the
      generic text, which hides the owner's approved refusal. The CTO
      decides.
      *CTO call, 2026-12-09: it stands. The owner approved the refusal's
      text and its wait for members to read; a refusal the page hides
      would not be the answer given.*

## Open in PT-13b1 — what asking the first token again leaves open

- [x] **Readiness and the first-deployment run's views wait for the asks
      made again.** Q5 says the retry never applies to readiness or the
      G1 checks, and none of their own requests is asked again. But
      readiness's store question goes through the web app's adapter, and
      the first-deployment run's views are the adapter's: when either is
      the request that needs a first token, it waits for that token's
      asks, up to about 14 s, as any request does (ADR-0235 Decision 3).
      The probe alone passes 0. Keeping them to one ask would need a
      count of their own through the adapter, outside this milestone's
      files. The CTO decides.
      *CTO call, 2026-12-09: it stands. Q5's answer names what is asked
      again: the first token, read as a token asked while none usable is
      held (C-12), by whatever request needs it. A store, readiness or
      check request of its own is asked once, and the token checks of
      the first-deployment run ask once through the probe.*
- [x] **The late `503` of the fresh-limit test comes at about 2.2 s, not
      2.9 s.** C-13 names a `503` answered at about 2.9 s. That answer
      would come within 0.1 s of the first limit's end, so a loaded CI
      machine may see that try cut off by the limit instead, and a try
      with no answer is not asked again. At about 2.2 s the answer keeps
      0.8 s from that end, and the 1.5 s wait after it starts the next
      try past it, as load only delays it (ADR-0235, Tests). The CTO
      decides.
      *CTO call, 2026-12-09: accepted. The test pins C-13's rule, that a
      try before the first limit's end shares it and a try after it gets
      a fresh one, with margins that CI load does not cross.*
- [x] **Two comments still say the adapter's client asks nothing
      twice.** `googleCloudStorageClient`'s comment in `client.ts`, and
      the one on its use in `createGoogleCloudStorageViews`, were true
      of every request; since ADR-0235 the token request is the one
      exception. The CTO decides when they are narrowed.
      *CTO call, 2026-12-09: narrowed in this milestone. Both comments
      now name a token asked with none usable held as the one exception
      (ADR-0235).*
- [x] **The scheduler guard does not count gaxios's `retry: true`.** A
      gaxios request or client given it, with no retry option, also asks
      again after waits of its own. The guard counts the option's names
      alone (C-11); the adapter's client sets `retry: false`, and no
      request of ours sets `retry` outside the token's retry option.
      Whether the guard should count it too is not decided. The CTO
      decides.
      *CTO call, 2026-12-09: the guard stays as C-11 says. A gaxios
      `retry: true` is a wait of ours like any other and needs the
      owner's yes first; review holds it.*

## Open in PT-14a1 — what the worker's start check leaves open

- [x] **A refused trust-widening setting is not named.** C-1 keeps
      `variables` to the worker schema's keys, and the trust-widening
      rule reads settings the schema does not name, so such a start is
      refused as `ENVIRONMENT_INVALID` with no name (ADR-0237 Decision
      1). Adding the five names to the closed list would tell an
      operator which one to unset, still without a value. The CTO
      decides.
      *CTO call, 2026-12-09: it stays as C-1 says. The line names only
      the worker schema's settings; the trust-widening settings are
      named in ADR-0237 Decision 1, where an operator looks for an
      `ENVIRONMENT_INVALID` with no name.*
- [x] **Refused settings may come to light in two rounds.** zod runs
      the storage and address rules only once every named setting
      parses, so a setting refused by those rules is named only after
      a malformed one is fixed, as in the web app's schema; and the
      database and store rules are judged only when the environment
      parses (ADR-0237 Decision 2). Running them on the raw values too
      would name every refusal at once. The CTO decides.
      *CTO call, 2026-12-09: it stands, as in the web app's schema.
      Every round refuses the start and starts no work, so a second
      round costs one more start and nothing else.*

## Open in PT-14a2 — what the worker's start file leaves open

- [x] **`main.ts` imports the schema's loader too.** The CTO's split
      names static imports of the check and the logger only; the check
      takes its loader as `loadEnv`, so `main.ts` also imports
      `loadWorkerEnv` from `@app/shared`, read here as part of the
      check. A test pins the three imports. The CTO decides. *CTO call,
      2026-12-09: it stands. The loader is the check's own input, so
      importing it is part of importing the check; the test that pins
      the three imports holds the rule.*
- [x] **A check that throws is reported as `worker start refused` with
      no codes.** None is known to throw: the loader never does, and the
      composer's check counts an image it cannot read as not reviewed.
      If one did, the line carries the constant message alone and the
      exit code is 4. A closed code for it would be a new rule. The CTO
      decides. *CTO call, 2026-12-09: it stands. No code would be true
      of a cause nobody knows, so the line carries none; the start is
      still refused and nothing of the error is written.*
- [x] **`pass` is the only word, and alone.** `pass` followed by
      anything is refused as arguments, exit code 2, as is any other
      word, in any case. Nothing names an option yet. The CTO decides.
      *CTO call, 2026-12-09: it stands until a milestone names an
      option.*
- [x] **An accepted start ends with nothing run.** It cannot happen
      while the production routes are empty (ADR-0237 Decision 3); if it
      did, `main.ts` would end with no line and exit code 0, the plan's
      "end there" (section 3.5), until PT-15a adds the pass. The CTO
      decides. *CTO call, 2026-12-09: it stands. Nothing reaches it
      until a route exists, which only PT-25 adds (C-3); the pass that
      takes its place is PT-15a's.*
      *Amended in PT-15a: an accepted start now loads and runs the pass
      and ends with its exit code, 0 or 3 (ADR-0245); still none is
      accepted until a route exists.*
- [x] **The logger is made at its default level.** It is made before the
      environment is read, so `LOG_LEVEL` does not apply to the start's
      lines; each is at error level, which every level writes (ADR-0237
      Decision 5). Whether the pass's own lines follow `LOG_LEVEL` is
      PT-15a's. The CTO decides. *CTO call, 2026-12-09: it stands. Every
      line the start writes is at error level, which every level of the
      logger writes (ADR-0237 Decision 5).*
      *Amended in PT-15a: the pass writes through the same logger, so
      `LOG_LEVEL` does not apply to its lines either; its finished line
      is at the `INFO` level, which the default level writes (ADR-0245
      Decision 2, "Open in PT-15a").*

## Open in PT-14a3 — what the production worker's assembly leaves open

- [x] **The reconciliation guard and the production folder's guard
      are PT-14a3b's.** The CTO's split names them as PT-14a3's seam
      for a follow-up PR, and PT-14a3 stops there. PT-14a3b adds
      `packages/domain/src/reconciliation/dormancy.test.ts` (F12: the
      files that build reconciliation maintenance and its two services
      are the two assemblies and the files that define them) and
      `apps/worker/src/production/dormancy.test.ts` (S10: the folder
      listed exactly, nothing of a provider's route, the development
      pipeline or the test provider's kit in it, and imported only by
      `main.ts`). ADR-0239 Decision 4 names the follow-up.
      *Done in PT-14a3b (ADR-0240): both guards are in, as named. The
      reconciliation guard matches each builder's name, not only its
      call, so an import under another name is caught; the folder
      guard reads only paths after `from`, `import`, `import(` and
      `require(`, and skips a `typeof import()` type argument, so
      `main.test.ts`'s `vi.doMock` path and its type argument are not
      counted as imports.*

## Open in PT-14b2 — what the policy and pass-size settings leave open

- [x] **An unset or malformed setting is `ENVIRONMENT_INVALID`.** The
      CTO's row names two problems, for a policy the validator refuses
      and a pass size past the ceiling. A setting unset in production,
      or not decimal digits alone, is refused by the schema and named in
      `variables`, since the validator has no reason for it (ADR-0241
      Decisions 1 and 2). The same code names an unset one where the
      start check would otherwise accept, a case the schema leaves
      unreachable (Decision 4). The CTO decides.
      *CTO call, 2026-12-09: stands. A missing or malformed value is a
      fault in the environment, which ADR-0237 already reports as
      `ENVIRONMENT_INVALID` by name; the validator's reasons are for a
      policy that parses.*
- [x] **A number past the safe integers reads as "not positive".** A
      digits-only window or threshold that large passes the schema and
      is refused by the validator's own test, whose reason is
      `RECONCILIATION_WINDOW_NOT_POSITIVE` or
      `STALE_THRESHOLD_NOT_POSITIVE`; the reason is the validator's,
      unchanged. The CTO decides.
      *CTO call, 2026-12-09: stands. The validator's closed reasons
      are merged and are not widened for a value no one would set; the
      line still names the setting's reason, and the value is refused.*
- [x] **The line's `policyReason`.** A refused start's line gains this
      field only with `RECONCILIATION_POLICY_INVALID`, so every other
      line keeps ADR-0237 Decision 5's keys. The CTO decides.
      *CTO call, 2026-12-09: stands. The field is one of the
      validator's closed codes, never a value, and an operator needs it
      to tell which rule refused the policy.*
- [x] **The start check's imports.** It now imports `@app/domain`, for
      the validator, and `./context`, for the ceiling; the static test
      that pins its imports lists both. Neither builds an adapter or
      asks anything (ADR-0241, Consequences). The CTO decides.
      *CTO call, 2026-12-09: stands. The validator and the ceilings
      are the domain's own, as C-10 asks; the static test still pins
      the file's imports to that list, with no database, store or
      provider among them.*

## Open in PT-14b3 — what the lease and retry settings leave open

- [x] **The six settings' names.** The CTO's row names no setting.
      They are the runners' default constants' names without
      `DEFAULT_`: `MEDIA_VALIDATION_LEASE_MS`,
      `MEDIA_VALIDATION_RETRY_DELAY_MS`, `COMPOSITION_LEASE_MS`,
      `COMPOSITION_RETRY_DELAY_MS`, `DELIVERABLE_VALIDATION_LEASE_MS`
      and `DELIVERABLE_VALIDATION_RETRY_DELAY_MS` (ADR-0242 Decision
      1). The CTO decides.
      *CTO call, 2026-12-09: stands. Each name says which runner's value
      it is, and matches the constant it replaces in production.*
- [x] **The line names the refused settings, as `workSettings`.** The
      runners' validators throw, with no closed reason, so the line
      carries the names of the settings refused, only with
      `WORK_VALUES_INVALID`, and nothing of what was thrown (ADR-0242
      Decision 2). Leaving the names out would leave an operator to
      find which of six was out of range. The CTO decides.
      *CTO call, 2026-12-09: stands. The names are the schema's own
      keys, never a value, as `variables` already carries for
      `ENVIRONMENT_INVALID`.*
- [x] **The check takes anything a validator throws as a refusal.**
      The validators throw `AppError`, with `VALIDATION_FAILED` or
      `CONFIGURATION_ERROR`; the check does not tell them apart, and
      keeps nothing of either (ADR-0242 Decision 2). The CTO decides.
      *CTO call, 2026-12-09: stands. Either code means the runner would
      refuse to be built with that value, which is what the start check
      is for.*
- [x] **The shape is the start check's own type, pinned to the
      assembly's.** `WorkerStartWork` is written in `start-check.ts`
      and a type test holds it equal to the assembly's `work`, so the
      start check imports nothing from `assembly.ts` and its static
      test's list of imports is unchanged (ADR-0242 Decision 3). The
      CTO decides.
      *CTO call, 2026-12-09: stands. The type test fails if the two ever
      differ, and the start check stays free of the assembly's imports.*
- [x] **How the test reads what a runner is given.** The runners keep
      their values private, so the test loads the start check and the
      assembly again with the three runner classes replaced by
      subclasses that note their arguments; a policy is recognised
      only by the module that made it, so both are loaded together
      (ADR-0242 Decision 3). The CTO decides.
      *CTO call, 2026-12-09: stands. It reads what each runner is built
      with and changes no runner; widening a runner to expose its values
      was not worth it.*
- [x] **No earlier item names the lease and retry values.** Searched
      by text (`lease`, `retry delay`, `timing values`): the item "Set
      the production scheduler's timing values from measurement" names
      the stale threshold, the URL lifetime, cadence, batch size and
      concurrency, not a lease or a retry delay, so it is not amended.
      Every other item that names a lease names it as a mechanism,
      never its value, so none is amended either.
      The values wait on the owner's Q2 of 2026-12-09, unanswered, and
      are set where the worker's job is declared. The CTO decides.
      *CTO call, 2026-12-09: stands. The values are the owner's (Q2) and
      are set where the job is declared, so no TODO item needs a value
      now.*

## Open in PT-16a — what the work-defects table leaves open

- [ ] **Decide how long work defects are kept, with organization
      deletion.** Nothing deletes a record (C-19): any period is a new
      value and belongs to the data-lifecycle plan. With no foreign
      key, an organization's records also outlive its deletion (S12);
      the period chosen must say what happens to them then
      (ADR-0243).
      *Amended in PT-16c: the listing audits each organization it
      lists, and the audit log names its organization by foreign key,
      so a record that outlives its organization stops every listing
      that reaches it, which then shows nothing (ADR-0248,
      Consequences).*
- [ ] **PT-22b: add a cycle to the key if recovery reuses a subject's
      id.** The key `(step, subjectId, family, code)` assumes a
      recovery cycle works on a new subject (ADR-0243 Decision 4,
      F11). If PT-22b's recovery reuses a job's or a version's id, the
      same defect after recovery writes nothing; PT-22b then adds its
      cycle to the key, by a later migration.
- [x] **The steps' names.** The plan named two steps; C-20 adds the
      composition plan, so `step` has three values, named as the
      worker names its steps: `COMPOSITION_PLAN`, `COMPOSITION`,
      `DELIVERABLE_VALIDATION` (ADR-0243 Decision 1). The CTO
      decides.
      *CTO call, 2026-12-09: The three names stand, as the worker names
      its steps.*
- [x] **No CHECK ties a family to a step.** C-20 says which step
      records which family (composition and the final validation both
      record the settlement defect); the table does not hold it, and
      PT-16b's callers hold it in code (ADR-0243, "Considered and not
      done"). The CTO decides whether the table should hold it too.
      *CTO call, 2026-12-09: No CHECK is added: which step records which
      family is C-20's rule, held by PT-16b's callers and their tests.*
- [x] **One raw `INSERT … ON CONFLICT` on the record's key.**
      `createMany` with `skipDuplicates` names no key, so a conflict
      on `id` would pass in silence; the id is the repository's own,
      `wdf_` and `randomId`, made in code with no database default, as
      for transition events (ADR-0243). The CTO decides.
      *CTO call, 2026-12-09: The raw statement and the `wdf_` id stand:
      the conflict that is dropped is the record's key alone.*
- [x] **The seed rows are found by their organization.** `check.sql`
      finds seeded rows by a key column holding `seed35`; the level-39
      rows carry the PT-8b seed's organizations, so its line keys on
      `organizationId` and the check's rule is unchanged. The CTO
      decides.
      *CTO call, 2026-12-09: The line keyed on `organizationId` stands;
      the check's own rule is unchanged.*
- [x] **Whether a record's ids get a bound.** `isWorkDefectRecord`
      takes any non-empty `organizationId` and `subjectId`, and the
      `TEXT` columns are unbounded; a length or shape bound would be a
      new number, so none is added (ADR-0243 Decision 2). The ids come
      from scoped rows, through an internal port. The CTO decides.
      *CTO call, 2026-12-09: No bound now: PT-16b's callers pass their
      own row's organization and id, never outside input, and the
      non-empty check stands.*

## Open in PT-16b — what the defect records leave open

- [ ] **PT-21: record the other runners' defects.** Only the
      composition plan, composition and the final validation record a
      defect (ADR-0244). Launch (`JobLaunchDefect`), attempt failure
      settlement, Transaction L's scene closure, media validation,
      Transaction K's scene delivery, media failure resolution and
      automatic media recovery keep at most a code in one pass's
      report. PT-21 or a later milestone decides whether and how these
      are recorded; recording them in `work_defects` would need a later
      migration to add their families.

## Open in PT-15a — what the one-pass command leaves open

- [ ] **What the row that declares the worker's job must do** (C-17,
      S16, F19). No worker job is written as infrastructure code
      before it, so P1, P11 and `jobs.json` still refuse one. That
      row, before G4, gives the job: its own service account, never
      `vtv-web-run`; no secret of the web app's; no override of its
      environment at run time; a database role with `INSERT` and no
      `UPDATE` or `DELETE` on `work_defects`, which a failed record
      otherwise swallows (ADR-0244); P2's and P14's name lists in
      `tests/infra/policy.test.ts` extended to the worker schema's
      names, where they are held today to `serverEnvSchema` (P2's
      secret names, and P14's `WEB_ENV_NAMES` with
      `KEEP_ALIVE_TIMEOUT`); the task timeout, retries and memory,
      `/tmp` being memory there (T8k, T4); and the values of Q1 to
      Q3 of the card of 2026-12-09: the reconciliation policy, the six
      lease and retry values and the pass size. It has no trigger
      (proposal default 8), and A5 waits on it.
- [x] **The pass's lines do not follow `LOG_LEVEL`.** `main.ts` makes
      the logger at its default level before the environment is read,
      and the pass writes through it, so `worker pass finished`, at
      the `INFO` level, is always written and `LOG_LEVEL` applies to
      no line of the worker's (ADR-0245 Decision 2). The CTO decides.
      *CTO call, 2026-12-09: it stands. A pass writes one line, at
      `INFO` when it finishes and `ERROR` when it stops, so no level
      a job could set would drop a line it needs. The logger follows
      `LOG_LEVEL` once a worker line needs a level.*
- [x] **A finished pass exits 0 even when an item failed.** C-5's
      codes are 0, 2, 3 and 4; a failed item is counted in the line
      and left to its lease or retry delay, and only a step that
      throws makes it 3. The development command's 1 for a failed
      item is not used. The CTO decides.
      *CTO call, 2026-12-09: it stands. C-5's 0 is a pass that ran
      every step. A failed item is the next pass's work, by its lease
      or retry delay; a non-zero exit would have the job's own retry
      run the pass again, and only the job's declaration decides when
      a pass runs again.*
- [x] **A stopped pass's line carries the counts so far, and a build
      that throws names no step.** `worker pass stopped` has `step`,
      `code` and the counts of the steps before the one that threw; a
      throw while the client, runner, recorder or assembly is built
      gives `step` `null` and empty counts. `worker pass finished`
      carries every step's counts too: C-5 names closed codes and
      names, not counts, and both lines take them from the development
      command's (ADR-0108 Decision 4). A pass that cannot be loaded,
      or a throw that escapes it, is refused as a start (exit code 4).
      The CTO decides.
      *CTO call, 2026-12-09: it stands. C-5's "never a value" keeps
      settings, error text and stacks out of the line; a count of the
      pass's own work is none of them and names no row, as in the
      development command's lines. A build that throws is a stopped
      pass with no step. The exit code 4 for a throw that escapes the
      pass is reached only when the pass's own error line throws.*
- [x] **Media recovery's guard admits the pass for `.runOnce(`.** C-8
      and ADR-0239 Decision 4 leave the five route steps' guards
      untouched, but that guard bans any `.runOnce(` in production, as
      a caller of any runner, and admits the development command so;
      without the pass's admission C-12 cannot be built. It now admits
      the pass for that string alone; its recovery calls stay banned,
      and the assembly builds no recovery. Media validation's guard
      also bans the process runner's builder everywhere, so it admits
      the pass for `createDefaultProcessRunner(` as the managed-output
      guard does (ADR-0245 Decision 5). The CTO decides.
      *CTO call, 2026-12-09: accepted. C-8 itself admits the pass for
      `createDefaultProcessRunner(` and `.runOnce(`, and that named
      admission wins where a route step's guard bans `.runOnce(` for
      every caller. "Not touched" holds for what those guards protect:
      no route step's own call is admitted, and the assembly builds no
      route step.*
- [x] **Only the count tables moved.** The six sums the development
      command writes inline for steps that report counts (maintenance,
      K, L, F, I, J) are written again in the pass, so the command is
      unchanged; a later change to one is made in both. The CTO
      decides.
      *CTO call, 2026-12-09: it stands. Moving the sums would change
      the development command, which this row does not need to change;
      each sum is one line beside its step.*
- [x] **Seven guards' dormancy claim is older than the assemblies
      and the pass.** The headers of the `dormancy.test.ts` of
      `attempt-failure-settlement`, `failed-job-scene-closure`,
      `scene-delivery`, `deliverable-composition`,
      `deliverable-composition-execution`, `deliverable-validation`
      and `media-validation-lifecycle` claim that nothing in
      production constructs the step's runner or repository; the two
      worker assemblies construct them by name, the production pass
      calls the runners' `runOnce`, and each guard's checks admit
      exactly that. The checks are right and only the prose is old.
      *CTO call, 2026-12-09: one comment-only PR rewrites each
      header's dormancy claim to what its checks admit, before A5.
      PT-15a rewrote the comments of the media validation, attempt
      failure settlement, failed job scene closure and scene delivery
      runners, and the validator's, in the shape of I's, J's and G's,
      and the guards' note on the development command, which the pass
      made false.*
      *Done in PT-16d, comment only: each of the seven headers now says
      what its guard's checks admit. The five whose scan stops short of
      `apps/ops/src` or of the whole `packages` tree first name the
      sources they read: the scene delivery and media validation guards
      skip `apps/ops/src` and all of `packages/shared` but its
      environment schema, the composition
      execution and validation guards skip `apps/ops/src`, and none of
      the five reads the AI provider, observability or queue packages.
      In what each guard reads, outside the step's own files and the
      package indexes, only the two worker assemblies may build what the
      guard names, and they build it by name; no guard lets them call an
      entry point it lists, and the media validation guard also admits
      the pass's one process runner. Only the development pipeline
      command and the production worker's one pass may call `runOnce`,
      which the scene delivery, composition execution and media
      validation guards check and the other four say they do not hold;
      no production start reaches the pass until a route exists
      (ADR-0237). Each header says its test titles are older than the
      assemblies and the pass, and the inline notes that named one
      assembly or the pipeline command alone now name both assemblies or
      the pass too. No check, import, string literal or test title
      changed.*

## Open in PT-15b1 — what the worker's bundle leaves open

- [x] **The two subpaths' names and contents.** The row says "the
      narrow storage subpath if needed" and names none. The worker
      imports storage through `@app/storage/managed-output-steps`
      (the probe, the composer, the validator, the clean-master store,
      the composition's I/O, the process runner's builder and types,
      the two program constants) and `@app/storage/production-refusal`
      (`assertNotProduction` and its error), each a folder re-exporting
      named modules, since the test runner resolves a subpath to a
      folder's `index.ts` (ADR-0246 Decision 1). The CTO decides.
      *CTO call, 2026-12-09: accepted. Each subpath re-exports named
      modules and nothing else, as ADR-0246 Decision 1 lists them; the
      root stays as it is for every other importer.*
- [x] **The refused names go past C-15's words, by derivation.** C-15
      names provider classes and hosts and "the fake kit's export".
      The list also holds `FetchHttpClient`, the providers' HTTP
      client in `packages/video-providers/src/http.ts`;
      `fake-provider.internal`, the test provider's output host; and
      every export of `src/fake/`, `fakePredictionIdFor` among them,
      which the package's root does not re-export. A test derives the
      list from that package (ADR-0246 Decision 4). The CTO decides.
      *CTO call, 2026-12-09: accepted. C-15 refuses code that can
      call a provider; the providers' HTTP client, the test provider's
      host and its kit are that code, and the derived list fails a
      test when the package adds a name in the forms the test reads
      (ADR-0246, Consequences).*
- [x] **The managed-output guard admits the new subpath for one
      word.** It refuses `ffprobe` in every production file but the
      probe's and the two existing barrels; the subpath re-exports the
      probe's module by its path, so it is admitted for that word
      alone, by name, and every other ban still holds for it. The CTO
      decides.
      *CTO call, 2026-12-09: accepted, as C-8 admits named files for
      named calls: the subpath names the probe's module and runs no
      process, and the probe itself stays the one file that may.*
- [ ] **No run in CI loads the pass's code.** The bundle's one run is
      bare; PT-15b2's runs end at the start check, which refuses every
      production start for want of a route. The pass's module was
      loaded once by hand in a bundle (ADR-0246 Decision 6). Its
      CommonJS dependencies' `require` calls, which throw in an ESM
      bundle, are reached only through a proxy setting the image
      refuses to bake, or where Node.js lacks `ReadableStream` or
      `DOMException`, which Node.js 22 has; but for fetch-blob's
      `buffer`, required when gaxios loads node-fetch on the first
      Cloud Storage request, whose throw fetch-blob's own `try`
      ignores, at no cost on Node.js 22. A run that loads the pass in
      the image waits for an accepted start: PT-25, behind A5 and A6.

## Open in PT-16c — what the defect listing leaves open

- [ ] **Give the defect listing its own role, grants file, secret and
      job before A5** (C-22, S5). `list-work-defects` (ADR-0248) runs
      against development and CI databases only, and the ops image
      stays provisioning's alone. With PT-22a's operator sign-in or
      the row that declares the worker's job, whichever is first: a
      read-only database role of its own (`SELECT` on `work_defects`,
      `INSERT` and `SELECT ("id")` on `audit_logs`, as S5's option (a)
      names), its own grants file, whose policy test refuses any
      `UPDATE` or `DELETE` on `work_defects` by any role, its own
      database address secret and its own job. A5 waits on it. Until
      then it is never run against production from a workstation.
- [x] **The listing's choices where the plan is silent** (ADR-0248).
      Records are ordered by `createdAt`, then id, and `createdAt` is
      printed in UTC; a blank `--organization` is refused like the
      other options; exit code 1 is not used, since nothing is refused
      once the arguments and environment pass; the listing calls
      provisioning's refusals, now exported from its file, rather than
      copying them. The CTO decides.
      *CTO call, 2026-12-10: all four stand. Exporting provisioning's
      refusals changes none of its behaviour, which its own tests
      hold.*
- [x] **No bound on how many records one listing prints.** C-21 names
      none, and a bound would be a new number; `--since` keeps a
      listing short. The read and its audit entries share one Prisma
      interactive transaction with no time of its own, so a listing
      whose read and audits outlast Prisma's default fails as not
      completed, exit 3, and prints nothing (ADR-0248, Consequences).
      The CTO decides whether a bound is needed before A5, and one
      decision covers both the count and that time.
      *CTO call, 2026-12-10: no bound now. A record is written once
      per step, subject, family and code, so a window holds few, and
      an operator whose listing fails as not completed narrows
      `--since` or names `--organization`. A bound or a time of the
      listing's own would be a new number for the owner, asked only
      if a listing in use needs it.*

## Open in PT-20a — what the content check's port leaves open

- [ ] **A real photo source for the content check** (C-2, F5). The
      start is to get `NO_PHOTO_SOURCE`, whose every read rejects,
      until PT-26 builds a `ModerationPhotoSource` with its adapter:
      bound to the organization and the asset, returning the
      normalized JPEG's bytes once their stored digest is checked,
      never a key or a link (ADR-0249 Decision 3). Waits on T7.
- [x] **The port's choices where the plan is silent** (ADR-0249).
      `ALLOWED` names the items it checked and must name exactly the
      request's; a request with no item, an item that is not one, or
      one item twice refuses every answer; an answer that throws while
      it is read is `MALFORMED`; a blocked photo's category is given
      with its asset id; a test marker naming anything but one of the
      eleven answers `UNAVAILABLE`, and the unavailable marker wins
      over any block; scene positions count from 1; the selector
      throws any failure but the guard's refusal. (The photo's asset
      id is plan 3.2's; the `MALFORMED` cause is C-5's.) The CTO
      decides.
      *CTO call, 2026-12-10: all stand. Each fails closed, which C-4
      asks of the real check; an unknown test marker answering
      `UNAVAILABLE` departs from C-11's "everything else is allowed"
      for the same reason. PT-20b1 builds one `NOTES` and one
      `AVOID_NOTES` text from the project (C-7), so a start never
      repeats an item.*

## Open in PT-21a1 — what the free-retry allowance leaves open

- [ ] **The free-retry limit per scene** (Q3). The decision takes it
      as a required input with no default (ADR-0250 Decision 4); the
      recommended 1 is not written. PT-21c sets it to the owner's
      answer; "no per-scene limit" would change the input there.
- [ ] **What counts as one free retry** (Q2). The decision assumes
      the default, one retry of one scene; PT-21c changes the count if
      the owner answers otherwise.
- [ ] **A mid-period upgrade's allowance** (C-31; one of PT-20b2's
      items, added here first). A period's plan is frozen (ADR-0056),
      so the period's own plan decides until an upgrade rule exists;
      upgrade is not built.
- [ ] **Free retries of a regeneration** (C-19, C-31; one of
      PT-20b2's items, added here first). Only initial generations
      are candidates; regeneration waits for its Unit cost ("Decide
      what a customer regeneration costs in Units").
- [x] **The free-retry decision's choices where the plan is silent**
      (ADR-0250). Candidacy is inside the pure decision; the request's
      limit comes before the allowance when both are reached; an
      attempt with no certainty is no candidate; one with no
      orchestration state has not ended, as in K; an archived
      Property's request is one; a limit of 0 is refused; a malformed
      count or an unmapped plan key throws, so `STEP_FAILED` is
      recorded. The CTO decides.
      *CTO call, 2026-12-10: all stand. Each keeps the decision the
      same as Transaction K's view of the request, refuses a value
      no owner answer gives, or ends a defect in a recorded step
      failure rather than a silent retry.*

## Open in RD-8 — what the work limits leave open

- [ ] **A signed-in flood can hold the signed-in limiter client**; an
      edge limit per client address is part 2's.
      *Amended in PT-10a11: no Cloud Armor rate rule at launch, the
      owner's answer to PT-10 Q9 (V11, ADR-0219 Decision 10); P4
      refuses one, so an edge limit is a new owner's answer.*
- [ ] **One upload link may be PUT many times within its 600 s**, and the
      PUT reads the whole body before checking its size
      (`storage/upload/route.ts:29-35`).
      *Amended in PT-2c1: the storage port has a create-only write on
      every store (`putObjectIfAbsent`), which nothing calls yet. The
      `PUT` still writes with `putObject`; PT-2c2 is to make it write
      only for a waiting photo, no more than declared, and never over a
      stored object (the CTO's decision 1, ADR-0197).*
      *Amended in PT-2c2: done for the link (ADR-0197). The `PUT` writes
      only for a `PENDING_UPLOAD` photo with no deletion requested and a
      Property not deleted, answering any other case as an expired link;
      no more than the declared size (`413`); and never over a stored
      object (`409`). A retry deletes the stored original before it
      signs. Open: the `PUT` still reads the whole body, up to 32 MiB,
      before it checks a size; and the residue in "Open in PT-2c2".*
- [ ] **Organization and Property creation are not limited**
      (`api/organizations/route.ts`, `POST /api/properties`); product
      owner: whether an organization without a plan may upload.
      *Amended in RD-11c: answered. The product owner decided on
      2026-11-26 that an organization without a plan or contract must not
      be able to upload, and that this is required before production
      uploads open (a launch gate); not built in part 1. Creation is
      still not limited; the decision did not address it.*
      *Amended in PT-1 (ADR-0194): the upload half is built. An
      organization with no plan gets no upload link, retried link or
      completion, and each refusal is audited. The product owner answered
      on 2026-11-27 that a Property needs no plan (Q3a); creation is still
      not limited.*
- [ ] **Page renders sign and audit a link per photo and the video
      preview per render, unlimited** (`thumbnails.ts:20-36`); a download
      link may be fetched with ranges for its 300 s.
      *Amended in RD-9a (ADR-0174): `GET /api/assets/{id}/download-url`
      also counts and audits, and a `Lax` cookie rides another site's
      top-level link to it; it is not a change, so the origin check does not
      cover it. `Sec-Fetch-Site` would.*
- [x] **No organization key exists**; reconsider with the storage quota
      and measured traffic.
      *Amended in RD-11c: answered (ADR-0173 Decision 1, PO-1). The
      product owner decided on 2026-11-26 that RD-8's work limits stay per
      account only, as built; no organization key is added.*
- [ ] **The start route's form size is not bounded**:
      `POST /api/video-projects/{id}/generations` reads its form with no
      byte limit before it counts; bound it before any production route
      serves a start (GS-10c, ADR-0111 Decision 5).
- [x] **Not limited, by name:** `POST /api/mfa/recovery-codes` (ADR-0054
      "MFA recovery"), invitation cancel, the storyboard compose route.
      *Amended in PT-12b1 (ADR-0233): answered in part. The product owner
      answered Q3 on 2026-12-09: `POST /api/mfa/recovery-codes` is now
      limited per account, 5 per 15 minutes (sign-in's value). Compose,
      30 per hour, is PT-12b1b's; invitation cancel, 50 per day,
      PT-12b2's, which ticks this item.*
      *Amended in PT-12b1b (ADR-0233): the storyboard compose route is
      now limited per account, 30 per hour (a video start's value).
      Invitation cancel stays PT-12b2's.*
      *Amended in PT-12b2 (ADR-0233): invitation cancel is now limited
      per account, 50 per day (sending one's value), on a policy of its
      own. PT-12b2 completes this item: all three named actions are
      limited under ADR-0233.*

## Open in RD-4c — what the development pipeline beside the emulator leaves open

- [ ] **Run the browser test on the emulator.** It keeps objects in its own
      folder and refuses both Cloud Storage settings (ADR-0159), so the web
      app's routes and the browser are not run against the emulator; the
      database suite runs the assembled pipeline there (ADR-0162 Decision
      5). Its helpers would need a second server or run. RD-11's
      production-mode test or part 2 is to decide.
      *Amended in RD-11b (ADR-0178 Decision 13): answered. The
      production browser test runs on the emulator in `production-mode`;
      the development browser test keeps its folder, so this stays open
      for it.*

## Open in RD-7e — what limiting the emails leaves open

- [ ] **Sign-up says "Email is already registered"** (ADR-0130), which
      tells which addresses have accounts, and it is not limited; a
      per-IP sign-up limit belongs to RD-8, the answer to the product
      owner. A forgotten count after a sign-in or a reset is a weaker
      signal of the same kind.
      *Amended in RD-8a (ADR-0173): sign-up is counted per client address
      before the account is made; with no client address it is not counted
      at all. The answer itself stays the product owner's.*
      *Amended in PT-13c1 (ADR-0236): a reset's delay tells it too, for
      an active account, and the product owner kept that on 2026-12-09
      (Q6, A, as recommended because this answer stays); the two signals
      go together, so changing this answer puts the reset's timing to
      the product owner again. Still open.*

## Open in RD-7d — what limiting sign-in leaves open

- [ ] **A stranger can keep a known customer signed out** (product
      owner's): five wrong passwords per cooldown hold the account; only
      the wait ends it until RD-7e, whose completed reset will clear it
      once (ADR-0172). A device-cookie exemption would fix it.
      *Amended in RD-7e (ADR-0172): a completed reset now clears it;
      five more wrong passwords hold it again.*
- [ ] **A flood can hold every sign-in on the limiter's 3 connections**:
      the others wait up to Prisma's pool wait, then fail closed.
      Measure on the deployment; a shorter pool wait or more connections
      would need a decision.
      *Amended in RD-8b (ADR-0173): signed-in routes count on a limiter
      client of their own, so a flood on sign-in, sign-up or reset no
      longer holds them; a signed-in flood can still hold that client. An
      edge limit per client address is part 2's.*
- [ ] **Disable a factor after 100 failures; email the person when a
      correct password is followed by wrong codes** (product owner's;
      NIST SP 800-63B, OWASP).
- [ ] **How support clears a real person's wait**: no operator command
      exists; one would be an audited admin action.
      *Amended in RD-8b (ADR-0173): daily keys (uploads, and invitations
      from RD-8c) can hold one person for up to a day; no key holds an
      organization.*
- [ ] **Whether entering a wait is audited.**
- [ ] **The MFA page's "Attempts left" counts this sign-in only**; the
      per-account limit may refuse sooner.
- [x] **Limit `POST /api/mfa/disable` and send `Retry-After`** with RD-8's
      first JSON route, if measurement asks for it.
      *Done in RD-8b (ADR-0173): JSON refusals answer 429 with
      `Retry-After`; `POST /api/mfa/disable` stays unlimited (ADR-0171
      Decision 4).*

## Open in RD-7c — what the rate-limit settings leave open

- [ ] **Measure `FORWARDED_FOR_TRUSTED_ENTRIES` on the deployment, and
      restrict ingress to the load balancer, before production.** Reaching
      the service's own URL bypasses the client-address key whatever the
      value; too low a value puts every client under one key. Part 2.
      *Amended in RD-9a (ADR-0174): reaching the service's own URL or
      `http` also refuses every form and JSON change there, since only
      `APP_BASE_URL`'s origin is accepted; redirect them at the front.*
      *Amended in PT-10a11 (ADR-0219 Decisions 8 and 9): ingress is
      the load balancer's alone, the service's own URL is off and
      `http` only redirects to `https`, written; measuring the value
      stays G1's.*
      *Amended in PT-10a13: documented as G1 check G1-29.*
- [ ] **Tune the per-address and per-IP values from measurement.** Five
      failures per 15 minutes per IP will catch people behind one carrier
      or office address; the IP key is idle until the setting is set.
      *Amended in RD-8g: the seven RD-8 settings join it; measure each
      key's highest count per subject in the first weeks.*

## Open in RD-7b — what the counters table leaves open

- [ ] **Measure the table's growth and the wait on one hot key in
      production.** Expired rows are deleted two per hit (ADR-0169), so
      rows follow recent traffic; a spray that cools many keys down keeps
      each for the decay period. A flood on one key queues on its row; a
      read-only check of a locked key before the hit would remove that
      queue, but must never refuse an unlocked key at its limit.
      *Amended in RD-8b: daily windows keep one row per active account and
      policy for up to a day.*
- [ ] **Raw comparisons of timestamp columns assume a UTC session.** The
      limiter converts its times explicitly; other repositories compare a
      `TIMESTAMP(3)` column with a parameter directly (for example
      `reconciliation-repository.ts` and
      `deliverable-validation-repository.ts`). Cloud SQL defaults to UTC;
      a different session zone could shift them.
- [ ] **Raising a limit's window or decay forgets some rows early.** A
      row's `expiresAt` is worked out from the values in force when it was
      written, so after a raise another key's hit may delete a row that
      the new values would still count. Lowering them deletes nothing
      early. Say so where RD-7c documents the settings.
      *Amended in RD-7c (ADR-0170 Decision 1): said beside the settings, in
      the ADR and `api-changes-rd-7c.md`. The decay is a constant, so only
      a window can be raised. Still open.*

## Open in RD-6d — what SMTP in the web app leaves open

- [ ] **Decide who reads bounces and complaints** (ADR-0168): the
      envelope sender is `EMAIL_FROM`; which mailbox reads bounces, and
      whether a bounced address is marked, needs the chosen service.
- [ ] **Decide whether sends need a pool or a cap** (ADR-0168): one
      connection per email and no cap on how many at once, so a burst of
      sign-ups may meet `421`; part 2, if volume needs it.
- [ ] **Decide whether readiness asks the SMTP server** (ADR-0168): it
      would need a deadline; decided with the deployment's layout in part
      2, as for ClamAV.
- [ ] **Decide whether a relay that trusts the source address may be
      used** (ADR-0168): the sender always logs in; allowing a relay
      without a login is a later decision.
- [ ] **Decide whether the worker sends email** (ADR-0168): it sends
      none; if part 2 gives it some, part 2 is to decide whether the same
      settings and rules apply.

## Open in RD-6c — what the SMTP settings leave open

- [x] **Decide whether to refuse the settings that widen what Node.js
      trusts** (ADR-0167): `NODE_EXTRA_CA_CERTS`, `NODE_OPTIONS` (which
      can carry `--use-openssl-ca` or a CA flag), `SSL_CERT_FILE`,
      `SSL_CERT_DIR` and `OPENSSL_CONF` add authorities rather than
      turning the check off, and a deployment may need one; which a
      production start refuses, or reports, is part 2's, with the
      deployment's layout.
      *Amended in RD-10a (ADR-0175 Decision 5): the web image sets
      `SSL_CERT_FILE` and `SSL_CERT_DIR` to Debian's own store, and RD-11
      is to trust its mail stand-in through `NODE_EXTRA_CA_CERTS`;
      whatever part 2 refuses must leave both possible.*
      *Amended in RD-11b (ADR-0178 Decision 5): the `production-mode`
      job's web container trusts this run's authority, which signed
      Mailpit's leaf, through `NODE_EXTRA_CA_CERTS` alone, and its
      sign-up and invitation mails
      arrive over required STARTTLS (measured locally; CI runs it
      first). What part 2 refuses stays open.*
      *Amended in PT-7a4: decided before the deployment's layout
      (ADR-0184). A production start refuses `NODE_OPTIONS` (whole),
      `NODE_USE_SYSTEM_CA` and `OPENSSL_CONF`, and accepts
      `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and `SSL_CERT_DIR`, so
      both are still possible. What a start reports moves to the next
      item, and `OPENSSL_MODULES` and `OPENSSL_ENGINES`, not considered
      before, are a new one, so this one is closed. G1 may amend it by a
      new ADR.*
- [ ] **Decide whether a production start reports
      `NODE_EXTRA_CA_CERTS`, and where** (ADR-0184 Decision 5): it is
      accepted in production and adds authorities. The start check
      (`startup.ts`) reports only why a start is refused (ADR-0151) and
      asks settings other than `NODE_ENV` only whether they are set
      (ADR-0159 Decision 5); a report that does not refuse has no place
      there yet, and PT-7a4 left `startup.ts` unchanged. Decide with the
      deployment's layout whether a start, readiness or a log line names
      that it is set.
- [ ] **Decide whether to refuse `OPENSSL_MODULES` and
      `OPENSSL_ENGINES`** (ADR-0184 Decision 5): they point OpenSSL at
      modules or engines it loads, and PT-7a4 did not consider them;
      Node 22's `cli.md` does not name them. Not refused today.

## Open in RD-6a — what the SMTP email sender leaves open

- [x] **Decide whether a send has a deadline of its own** (ADR-0166
      Decision 5): the product owner's. The library's limits end a
      connection that cannot connect, is not greeted or goes quiet for
      30 s, but a server that answers each step just inside that holds a
      sign-up, a reset or an invitation for minutes, and one that trickles
      bytes holds it without bound. A deadline in the repository's code
      is put to the product owner first.
      *Amended in RD-6d (ADR-0168): put to the product owner on
      2026-11-25, who chose to decide it in part 2; there is none in our
      code, and a production start may now choose SMTP.*
      *Amended in PT-13a1 (ADR-0234): answered. The product owner said
      yes, 30 seconds, to Q4 on 2026-12-09 at 01:41:50Z. Each send now
      ends by that deadline, kept in our code as the scheduler guard's
      second named timer; one it ends fails as any failed send does,
      with the code `SMTP_SEND_DEADLINE`.*
- [x] **Decide what a password reset answers while its email is sent**
      (ADR-0166 Decision 5): the product owner's. The send now costs a
      round trip to the mail server, so the delay of the answer can tell
      an address that has an account; RD-7's limits narrow that but do
      not close it.
      *Amended in RD-6d (ADR-0168): a production start may now send over
      SMTP, and the reset answer waits for a whole SMTP session for an
      address with an account, against one lookup for any other: a
      difference of up to seconds, which one request shows and a rate
      limit does not remove. Still open.*
      *Amended in RD-7e (ADR-0172): a fourth request for one address within
      the hour is refused before any lookup, the same for every address; one
      request's delay still tells an address with an account. Still open.*
      *Amended in PT-13c1 (ADR-0236): answered. The product owner chose
      A for Q6 on 2026-12-09 at 01:41:52Z: the reset keeps its answer
      and its timing, and the owner accepts that one request's delay
      tells whether an active account uses the address. Sign-up's answer
      tells it too ("Open in RD-7e"); if that answer changes, the
      reset's timing is put to the product owner again (ADR-0236
      Decision 4).*
- [ ] **Set the library's limits from the chosen service's numbers**
      (ADR-0166 Decision 5): 10 s to connect, 10 s for the greeting and
      for DNS, 30 s idle are provisional, part 2's.
      *Amended in PT-13a1 (ADR-0234 Decision 5): unchanged, waiting on
      the service's choice (T2); the whole send's deadline is separate.*
- [x] **Refuse `NODE_TLS_REJECT_UNAUTHORIZED` in production** (RD-6c):
      set to `0`, it turns off the certificate check of every connection
      that does not set its own; the SMTP sender sets its own, but the
      start check should refuse it as it refuses `NODE_DEBUG`.
      *Amended in RD-6c (ADR-0167 Decision 2): done; the schema refuses
      any non-empty value in production, as `NODE_DEBUG`.*

## Open in RD-5a — what the ClamAV scanner leaves open

- [ ] **Set up clamd for the deployment** (ADR-0163 Decision 6): on a
      private network or as a sidecar on loopback, its port reachable from
      the web app alone, since it speaks plain text, asks no credential and
      answers `SHUTDOWN`; its scan limits never below the 1.5.5 defaults,
      since a file past `MaxFileSize` is answered `OK` unscanned;
      `AlertBrokenMedia` off. Whether `AlertExceedsMax` and
      `ScanImageFuzzyHash` are on, and how freshclam updates its
      signatures, are part 2's. *Amended in PT-10a8 (ADR-0218): our
      image's `clamd.conf` writes loopback, the 1.5.5 floors,
      `AlertBrokenMedia` off, `AlertExceedsMax` and
      `ScanImageFuzzyHash` on; freshclam's daemon is off and
      signatures come with the pin (the owner's Q8). The sidecar is
      PT-10a10's.* *Amended in PT-10a10 (ADR-0219): the sidecar is
      written, on loopback; nothing is applied before G1.*
- [ ] **Measure the idle limit on the deployment's CPUs.** Sixty seconds
      held for 60 large photos at once on 4 CPUs; the silence a photo waits
      through grows with the photos ahead of it (ADR-0163 Decision 3).
- [ ] **Decide whether a peer that trickles bytes needs a deadline.** The
      idle limit does not end a connection that sends a byte now and then;
      only a deadline in our code would, and that is the product owner's
      to allow. Real clamd never did this. Not proposed now.
- [ ] **Decide whether the scanner counts toward readiness.** No `PING`
      or readiness check in RD-5: `PING` waited 3.7 to 7.5 seconds once
      clamd's queue was full. Decided with the deployment's layout in part
      2.
- [ ] **Photos left `SCANNING` by a restart mid-scan.** The scan runs
      inside the request; a deploy or a crash while it runs leaves the
      photo `SCANNING`, holding one of the Property's places, and nothing
      frees it. A sweep needs a rule on when a scan is abandoned and a
      loop: the product owner's, and blocked by the rule on schedulers.
      *Amended in PT-3c: a member can now delete such a photo, which
      frees its place and its count (ADR-0202, CTO call C18). The sweep
      is still open.*
      *Amended in PT-12a3: such a photo is now freed without a sweep.
      PT-12a2 (ADR-0232) ends it `FAILED`, "Malware scan could not be
      completed", its original kept, on the next upload link, completion
      or retry in its organization after
      `UPLOAD_ABANDONED_AFTER_SECONDS` (the owner's 15 minutes), so it
      frees its place and its count; no sweep, loop or timer runs, and
      PT-12a3's database tests hold it. The box stays open: until an
      upload request runs in the organization, a page view leaves the
      photo as it is, and the Units figure and the video start's storage
      refusal count it ("Open in PT-12a3").*
- [x] **Fix the upload panel's Retry before production.** Retry on a
      `FAILED` photo resets it to wait for its file, and choosing the file
      again makes a new asset, so the reset row keeps its place; with a
      scanner that can fail, an outage fills a Property.
      Retry should complete the photo again, which scans its stored bytes,
      and not show on `QUARANTINED`.
      *Amended in RD-5c (ADR-0165): done. Retry completes a `FAILED`
      photo again, sends a photo whose bytes never arrived the kept file
      through the same photo's new link, and is not offered on
      `QUARANTINED` or `REJECTED`; a `FAILED` photo is tried again only
      where the Property has a place left. An upload abandoned after a
      failed send still holds its place, the same question as photos left
      `SCANNING`.*
      *Amended in PT-12a2: an upload left `PENDING_UPLOAD` for more
      than the owner's 15 minutes is ended `FAILED`, "Upload did not
      finish", any file it has kept, by the next upload link,
      completion or retry in the organization (ADR-0232 Decision 5,
      the owner's Q2).*
- [ ] **Make the per-Property photo limit hold under concurrent
      requests.** A request for an upload link, and completing or retrying
      a `FAILED` photo (ADR-0165), each count the Property's photos and
      then change one; two at the same moment at 19 photos both pass and
      leave 21. Counting inside the change, or a per-Property lock, would
      close it.

## Open in RD-4b — what the staging sink's upload leaves open

- [ ] **Check when Google checks a resumable upload's precondition, before
      part 2 lets the worker store a scene.** The emulator checks
      `ifGenerationMatch=0` when the last chunk comes, and Google's
      documents do not say. If Google checks it only at the start, two
      sessions started before either finishes both finish, the later
      replacing the earlier, and first-wins fails without a sign. The
      fallback, a staging object rewritten to its key with
      `ifGenerationMatch=0`, is in ADR-0161. To be checked against a real
      bucket under the product owner's approval of that deployment.
      *Amended in PT-11a3: RP1 is that check, in the first-deployment
      suite, through the staging sink's client; on the emulator it
      passes, each upload's first part sent before either is
      completed. Google's answer waits for G1.*
- [ ] **Check the rest of the upload at the first deployment** (ADR-0161):
      that Google refuses a last chunk whose MD5 does not match; what it
      answers a chunk that breaks the 256 KiB rule; the form of its `308`
      answers and of the session's `Location`, and whether it ever keeps
      fewer bytes of a chunk than it was sent, which the adapter fails as
      retryable rather than send the rest; that a `DELETE` cancels a
      session, and what it is answered after a last chunk refused with
      `412`; and whether an abandoned session's bytes are billed for the
      week before Google ends it, which under Cloud Storage takes the place
      of the S3 bucket's lifecycle rule (ADR-0043).
      *Amended in PT-11a3: RP1 records, as a boolean, whether the
      session's `Location` is one the adapter's session rule takes;
      the rest is PT-11a3b's RP3 to RP6b.*
      *Amended in PT-11a3b: the wrong MD5 is RP3's; the `308`'s form
      RP4's, after one 256 KiB chunk; the 256 KiB rule RP5's; the
      `DELETE` RP6's; the `DELETE` after a `412` RP6b's. On the
      emulator each prints what the emulator answered; Google's
      answers are read at G1. Whether Google ever keeps fewer bytes
      of a chunk than it was sent (RP5
      only observes one chunk's `Range`) and whether an abandoned
      session's bytes are billed stay open for G1.*
- [ ] **Keep resumable sessions' URLs out of part 2's tracing.** A
      session's URL lets whoever holds it write to the bucket for a week,
      with no other credential. The adapter keeps it in memory and no error
      names it, but an HTTP client's tracer usually records each request's
      whole URL (ADR-0161 Decision 4).

## Open in RD-4a — what the worker's Cloud Storage view leaves open

- [ ] **Check the worker's first-wins write against a real bucket, at the
      first deployment.** The emulator ignores `X-Goog-Hash`, so that
      Google refuses an upload whose MD5 does not match, with `400` by its
      documents, is read and not measured (ADR-0160). Nor is whether Google
      answers `412` before the whole file is sent: either way nothing is
      stored, but a writer that loses its race may send a deliverable or a
      Clean Master first. Nor what Google's `412` names: the adapter reads
      any `412` as an object already stored, and the caller's read-back
      fails as retryable where nothing is. To be checked under the product
      owner's approval of that deployment.
      *Amended in PT-11a3c: WF2 sends the probe's create-only write
      with a wrong MD5 and WF3 an 8 MiB create-only write to a stored
      key, recording whether its answer came before the request had
      read its whole body. On the emulator WF2 is stored and
      `not-measurable`, and WF3 is answered `412` after the whole
      body (`early: "false"`); Google's answers are read at G1.*

## Open in RD-3b — what the Google Cloud Storage adapter's streamed read leaves open

- [ ] **Check what Cloud Storage answers a streamed read, at the first
      deployment.** The emulator does not show: whether a generation
      overwritten between a read's two requests answers `404` in a bucket
      without versioning (with versioning, the old generation is read);
      whether an answer already streaming is cut when its object is
      overwritten or deleted, which the emulator streams to its end; whether
      `fields` trims the size's answer; whether a range's answer says its
      length; and any of it over TLS (ADR-0157). The adapter relies on none of
      them: a cut or short answer ends the stream with a code. To be checked
      against a real bucket under the product owner's approval of that
      deployment.
- [ ] **Decide whether a `HEAD` should ask for an object's bytes.** The
      download route answers `HEAD` by reading and cancelling at once. On
      Cloud Storage that is the size's request and a request for the bytes,
      let go at once: of a 64 MiB object, between 1,946 and 66,481 bytes had
      reached the process on the emulator over sixteen runs, the size's answer
      among them (ADR-0157 Decision 1). Reading the size alone would change
      the port; how much Google bills for such a request is not measured.

## Initial-release contract — implementation and evidence gates (ADR-0052/0053/0054)

The product, commercial and production decisions are **settled**. Almost none of
them is **built**. Each item below records the settled decision and what remains.

### Implementation work — decision settled, nothing built

- [ ] **Render the AI-generated disclosure.** Settled: ADR-0052 Decision 8 fixes
      the text, the three modes and Mode A's geometry (bottom-right, white, no
      box, subtle, ≈1.25% of height, ≈3% margin, scaling for both orientations).
      Unbuilt at every layer: composition profile v1 draws no overlay, the
      deliverable verdict does not require one, and publication does not gate on
      one. This is a required initial-release feature, not a nicety.
      *In progress (approved 2026-10-20, `/mnt/project-files/cto/disclosure-proposal.md`).
      DS-1 (ADR-0071) built layer v1: six committed images, one per composable
      size, with the product owner's faint shadow and 12-pixel minimum, pinned
      in `@app/domain`. Nothing draws them into a video yet; DS-2 to DS-6 add
      FFmpeg to CI, the frozen mode, the Clean Master, the overlay and the
      publication gate. DS-2 (ADR-0072) added FFmpeg to CI: the composer and
      inspector pass on real FFmpeg, and each image survives a real encode.
      DS-3 (ADR-0073, migration 29) froze the mode on each job and deliverable
      version, Mode A only. DS-4 (ADR-0074, migration 30) added the Clean
      Master's record and its internal location, which no signed URL reaches.
      DS-5a (ADR-0075) let the composer encode the master and lay the
      disclosure over it. DS-5b-1 (ADR-0076) added the master's store and the
      inspector that checks its size and rate. DS-5b-2a (ADR-0077, migration
      31) gave the composition claim the version's mode and the master's key,
      and Transaction J2 the master's record. DS-5b-2b-1 (ADR-0078) switched
      the runner to profile v2: it makes the master first and the customer's
      video from the stored master with the version's disclosure. DS-5b-2b-2
      (ADR-0079) had J2 refuse a finalize that names no master, removed the
      one-pass encode, and ran the runner end to end on real FFmpeg. DS-6a
      (ADR-0080) has Transaction G publish a version only when its
      composition's frozen profile drew the version's mode and its master is
      recorded. DS-6b (ADR-0081) has the verdict require the composition's
      frozen frame size and the job's admitted length within one frame, and
      `finalizeValid`, Transaction G and discovery refuse a `VALID` verdict
      off that plan. The plan's six milestones are built, for Mode A; Modes B
      and C are not (see "Build Mode C gating and consent"). Nothing in
      production runs any of it.*
- [ ] **Choose the worker image's FFmpeg before composition is activated.**
      The media suites (ADR-0072) were measured on Ubuntu 24.04's FFmpeg 6.1.1
      in CI; no deployment carries FFmpeg yet. Whichever build the worker image
      ships, run `pnpm test:media` against it before it composes anything. The
      same image must carry `assets/disclosure/`'s six images and pass their
      directory, as an absolute path, as the composer's
      `disclosureLayerDirectory` (ADR-0075 Decision 3); without them the
      composer refuses to make a video. *Since DS-6b (ADR-0081) this run
      must include the runner suite's on-plan assertion: a build whose
      container duration differs from the frames by more than one frame
      would have every video refused as `DURATION_INVALID`, each holding its
      reservation.*
      *Amended in RD-10c (ADR-0176): the worker image carries Debian 13's
      FFmpeg and the six images at `/app/assets/disclosure`, with their
      checksums, and CI runs the media suites through
      `vitest.media.config.ts`, as `pnpm test:media` does, the runner
      suite included, against that very FFmpeg on every build. Passing
      the directory to the composer, running the suites on the FFmpeg a
      deployment runs, and activating composition stay part 2's.*
- [ ] **Re-measure the Clean Master's quality on the provider's real output.**
      `CLEAN_MASTER_CRF` 16 (ADR-0075 Decision 1) was chosen on three synthetic
      clips, the hardest an 8 Mbps encode of grainy footage: a loss of 0.25 dB
      and a master 1.5 times the video, within the approved plan's estimate.
      Before composition is activated, repeat ADR-0075's procedure on the
      verified route's own clips; a different answer is a new composition
      profile, not an edit of the constant. The same measurement checks
      `MAX_CLEAN_MASTER_BYTES` (ADR-0076 Decision 1): 1 GiB assumes no master
      is more than twice its video, and one that is would be stopped with a
      video that would have fitted.
- [ ] **Build Mode C gating and consent.** Organization-level enablement,
      `disclosure.none`, per-video consent with two affirmative checkboxes, and
      the consent evidence record (`organizationId`, `userId`, target,
      `disclosureMode = NONE`, `consentTextVersion`, `consentedAt`,
      organization-level enablement state) retained 10 years. Organization
      enablement must **not** be treated as authorizing any user on its own.
- [x] **Treat `disclosure.none` as `OWNER`-only protected authority.** ADR-0052
      Decision 10. Reject every grant or revoke attempt by `ADMIN` or any lower
      role — including an `ADMIN` acting on itself — as a refused, audited
      authorization change rather than a silent no-op. *Done in Phase 6D
      (ADR-0058).*
- [x] **Make `disclosure.none` individual-only in representation and
      enforcement.** No group permission, group inheritance, role template or
      Scope expansion may carry it, and the model should make that impossible
      rather than merely unused, so no indirect path — group membership, group
      edit or role change — can confer it. *Done in Phase 6G (ADR-0061): the
      `group_permissions` CHECK refuses it, the service refuses it to every
      group as `not_grantable`, and effective permissions drop it from any
      group source; no template carries it (Phase 6C). Scope, still unbuilt, is
      row reach and confers no permission.*
- [x] **Audit every `disclosure.none` grant and revocation** with the
      organization, affected user, acting `OWNER`, action and timestamp. *Done
      in Phase 6D (ADR-0058): `permission.granted` / `permission.revoked`, as for
      every grant.*
- [ ] **Enforce prospective revocation for new Mode C requests.** A revoked user
      cannot initiate a new Mode C generation or recomposition; revocation
      deletes no consent evidence, modifies no completed deliverable, and removes
      no audit history.
- [ ] **Persist and freeze the admitted generation's disclosure contract.**
      ADR-0052 Decision 10: disclosure mode, Mode C consent, and the
      `disclosure.none` and organization-level eligibility used at admission are
      captured immutably with the job. Reject mutation of an in-flight job's
      disclosure/logo output settings; apply later permission and organization
      changes only to newly admitted generations. No pre-delivery re-check and no
      automatic C → A fallback.
      *In part (DS-3, ADR-0073): the mode is stored on the job at admission and
      never updated, and each deliverable version records its own, bound into
      its input fingerprint. Only Mode A can be stored. Mode C's consent and the
      two eligibility snapshots arrive with Mode C, and the logo setting with the
      logo.*
- [ ] **Decide which disclosure mode a later version carries.** Today every
      deliverable version copies its job's mode, because nothing changes a mode
      (ADR-0073 Decision 3). Once a disclosure change plans a version in another
      mode, a later content regeneration of the same job plans a new version
      too. Whether that version keeps the mode of the customer's current
      deliverable, takes the job's admitted mode, or is chosen again at the
      regeneration's own admission (ADR-0052 Decision 10 makes a disclosure
      change "its own admission") is a product rule not yet stated. Decide it
      before disclosure changes are built.
- [ ] **Build disclosure-mode change accounting.** Recomposition, not
      regeneration. Three free changes per content video, then 1 Unit per further
      block of three; the initial selection is not a change; the count increments
      only on a successfully produced new deliverable; `A → B → A` is two.
- [ ] **Build the company logo pipeline.** One organization-level logo,
      OWNER/ADMIN managed, PNG/WebP with transparency, per-video ON/OFF default
      ON, placed clear of the disclosure, scaled to output dimensions, applied by
      recomposition. No forced VTaVision watermark.
- [ ] **Build the authorization model.** Groups, Scope
      (`ORGANIZATION`/`GROUP`/`OWN`), optional individual permissions, additive
      group permissions, no DENY, the six role templates and the full permission
      list. `video.share` is reserved and must not be exposed. At least one
      `OWNER` must always exist and the last `OWNER` cannot be deleted. **No
      longer blocked on the matrix:** the per-template permissions and default
      Scopes, the grant ceilings and the `disclosure.none` rules are all
      approved in ADR-0052 Decision 10, as are the Scope predicates, role-fixed
      Scope and Property assignment authority. What remains is implementation, itemized below — the grant
      matrix, ceiling enforcement on every grant path, self-escalation
      prevention, authorization-change audit, and the `disclosure.none` items.
      *Groups and group membership built in Phase 6F (ADR-0060). **Still
      unbuilt:** group permissions and Scope.* *Additive group permissions
      built in Phase 6G (ADR-0061). **Still unbuilt:** Scope.* *Property
      assignment, the data Scope needs, built in Phase 6H (ADR-0062). **Still
      unbuilt:** enforcing Scope on the content paths (6I).* *Reach enforced
      on the Property and photo paths in Phase 6I-1, and on analyses, video
      projects, storyboards and generation admission in Phase 6I-2
      (ADR-0064).*
- [ ] **Build user and group deletion.** `active`/`deleted` only — no suspension
      state, no restore. On user deletion: immediate access stop; 30 days of
      admin-only inspection of that user's videos; then physical deletion of all
      of them including old versions; other users' videos for the same property
      survive; legally retained evidence survives. Group deletion is
      **`OWNER`/`ADMIN`-only** (ADR-0052 Decision 11): a protected check that a
      granted `group.manage` cannot satisfy for any other role. On group
      deletion: users become ungrouped, lose only group-granted permissions,
      Properties become ungrouped and content returns to organization root with
      no content or child resource deleted; record organization, group, acting
      user and role, affected Property count or identifiers, and timestamp.
      *Group deletion built in Phase 6F (ADR-0060): `OWNER`/`ADMIN`-only even
      with a granted `group.manage`; members stay in the organization; the
      deletion is audited with the actor's role and the number of members
      removed. **Still unbuilt:** user deletion; ungrouping Properties and
      recording how many (no Property has a group until Scope); losing
      group-granted permissions (no group carries one until group permissions).*
      *Losing group-granted permissions built in Phase 6G (ADR-0061): a deleted
      group's permissions go with it, and an `ADMIN` may not delete a group
      whose deletion would take away a permission it could not revoke directly.*
      *Ungrouping Properties built in Phase 6H (ADR-0062): a deleted group's
      Properties become ungrouped, and `group.deleted` records how many.
      **Still unbuilt:** user deletion, which must also release the user's
      responsible-user assignments, as a member's removal does.*
- [ ] **Build the 30-day trash lifecycle** for properties, projects, images and
      videos, with the in-trash restrictions (no generate/regenerate, no
      disclosure change, no upload, no edit; preview/download still allowed when
      authorized) and no counter resets on restore.
      *A deleted Property's waiting videos end at once and their Units are
      released (the product owner's decision of 2026-10-29, ADR-0099), not
      held for the trash period, and a generating video whose attempt still
      waits before submission ends so its Unit is released too (ADR-0100),
      as does one launched and not yet being assembled (ADR-0102); one being
      assembled is never published, its Unit released at publication
      (ADR-0103). A restored Property's videos would be started again by the
      customer.*
      *Amended in PT-3c (ADR-0202): a member marks a photo or a Property
      deleted, with no restore, no trash preview and no physical
      deletion; whether launch takes these departures is Owner call 1.
      The restore's quota position is an item of "Open in PT-3c".*
      *Amended in PT-9c2: launch takes them (Owner call 1, ADR-0207);
      this item is not a launch gate.*
- [x] **Build storage quota accounting and thresholds** (80% / 90% / 100%), with
      the correct inclusion rules: count retained source images, normalized
      images and the current final video; exclude internal scene media,
      the internal Clean Master, composition temp, 30-day retained old versions
      and Audit/Billing records. No automatic deletion, no automatic overage
      charge.
      *Amended in RD-8b (ADR-0173): until this is built, the per-account
      upload limit is the only bound on stored volume; organizations and
      Properties are created without limit, and an organization without a
      plan may upload.*
      *Amended in RD-11c: the product owner decided on 2026-11-26 that
      the storage quota, each organization's storage cap under its plan
      (ADR-0053), is required before production uploads open (a launch
      gate); the CTO said it goes into part 2's plan. Not built in part
      1.*
      *Amended in PT-2a (ADR-0195, migration 36): each photo now keeps
      its declared size, its original's size and its thumbnail's size;
      rows from before keep NULL (Q12). Nothing counts them yet: the
      caps, the usage read and the thresholds are PT-3a to PT-5c's.*
      *Amended in PT-3a (ADR-0198): accounting built. The catalog holds
      each plan's cap in bytes, one statement reads an organization's
      usage, and `storageStanding` and `admitsUpload` compare in
      integers. Enforcement (PT-3b1, PT-3b2, PT-4), the figure and the
      notices (PT-5a, PT-5c) and the large-organization measurement
      (PT-3a2) are open.*
      *Amended in PT-3a2 (ADR-0199, migration 37): measured on a large
      organization; the usage read has an index of its own.*
      *Amended in PT-3b1 (ADR-0200): an upload link and a `FAILED`
      photo's retry are refused past the plan's cap, under the
      organization's lock. Completing a `FAILED` photo and the
      admission at `READY` are PT-3b2's; the video start's block is
      PT-4's.*
      *Amended in PT-3b2 (ADR-0201): a `FAILED` photo's completion and
      the `READY` write are admitted under the same lock, the latter at
      the photo's final size; photos no longer take usage past the cap.
      The video start's block (PT-4) and the notices (PT-5c) remain.*
      *Amended in PT-4 (ADR-0203): a video start is refused at or above
      the plan's cap, before its Unit period is opened. The figure and
      the notices (PT-5a, PT-5c) remain.*
      *Amended in PT-5a (ADR-0204): the Units page shows the usage
      figure to an `OWNER`, `ADMIN` or `BILLING` member, by role. The
      notices (PT-5c) remain.*
      *Amended in PT-5c (ADR-0204 Decision 5): built. The dashboard and
      the Property page show the 80% notice to an `OWNER` or `ADMIN` and
      the 90% and Full notices to them and every holder of
      `asset.upload`, on each render; for a member holding
      `asset.upload`, the upload panel is blocked with no plan or at
      100%. Still open, each in its own item: the +50 GB
      blocks (Q11) and the contract's end and lapse (Q2) ("Open in
      PT-1"), email notices (Q9) and Enterprise per-contract caps (Q15)
      ("Open in PT-5c"), Owner calls 1 and 2 (before G3), and a bound
      on the usage read's time ("Open in PT-3a2").*
      *Amended in PT-9c2: Owner calls 1 and 2 are answered (ADR-0207);
      2(b) is PT-2d's ("Open in PT-2b").*
      *Amended in PT-2d: 2(b) is built (ADR-0211).*
- [ ] **Produce and store a durable overlay-free Clean Master** at final
      composition (ADR-0052 Decision 17) and produce every customer deliverable
      from it by applying the disclosure/logo layer. Retain and delete it with
      its content's lifecycle, including trash/recovery and legal hold; never
      expose or allow download of it; and support disclosure/logo recomposition
      after scene-video deletion with **no provider call**.
      *In progress. DS-4 (ADR-0074, migration 30) built its record, one receipt
      per composed version, and its location,
      `org/{organizationId}/internal/clean-masters/{version}`, refused by every
      signed URL. DS-5b-2a (ADR-0077) made Transaction J2 its writer, in the
      commit that records the video's receipt; it records the receipt it is
      given and does not yet check it against the frozen profile. DS-5b-2b-1
      (ADR-0078) has the runner make a master and hand its receipt to every
      finalize; a stored video found without its master is a defect that
      holds that deliverable until an operator acts (ADR-0052 Decision 20's
      recovery, unbuilt). DS-5b-2b-2 (ADR-0079) has J2 refuse a finalize that
      names no master. DS-6a (ADR-0080) has Transaction G refuse to publish a
      version without it. Still unbuilt: a
      recomposed version naming another version's master (which then decides
      what its own Transaction J2 records, ADR-0077 Decision 3); when it is
      built, ADR-0080 Decision 2 must be revisited, because Transaction G and
      validation discovery require a master at the version's own key, and the
      table's CHECK ties the key to the row's version. And its deletion with
      its content: when physical deletion of
      videos ships, delete the master's object, then its row, then the version
      (RESTRICT holds that order), subject to legal hold, under the job and
      version locks Transaction G takes, because G reads the master's row
      without locking it (ADR-0080 Decision 2).*
- [ ] **Decide which Clean Masters outlive their purpose.** ADR-0052 Decision 17
      retains a master "with the associated retained video/property content"
      but does not say whether that covers (a) the master of a version that is
      never published, because its validation fails or a newer version
      supersedes it first, or (b) the master of content replaced by a paid
      regeneration, once that content's old final video passes its 30 days.
      Decide before any deletion of masters is built; it does not change how
      DS-5 makes one.
- [x] **Decide whether scene outputs move under the internal namespace** before
      any route lets a customer download a deliverable. ADR-0052 Decision 17
      makes scene media internal; their keys,
      `org/{organizationId}/generations/{attemptId}/output`, are outside
      `org/{organizationId}/internal/`, so the signers' refusal (ADR-0074) does
      not cover them. Nothing signs them today.
      *Decided in GS-12a (ADR-0115 Decision 5): they do not move. The signers
      and the verifier refuse a key whose third segment is `generations` as
      they refuse one whose third is `internal`.*
- [ ] **Build the internal service-recovery budget.** `base-plan included-user
      slots × 1` → **3 / 10 / 30** per organization per renewal period, from base
      plan slots — **not** active users and **not** purchased additional seats —
      shared organization-wide, never exposed. On exhaustion: stop automatic
      recovery, charge no further Unit, release the reserved Unit, escalate
      internally, allow one operator-granted manual free recovery. *Until it
      exists, nothing retries a provider-side failure, so Transaction K
      settles a `FAILED_RETRYABLE` attempt like a terminal one (ADR-0083
      Decision 2). When it is built, it decides first whether a failed attempt
      gets another, and Transaction K's candidates must then exclude a request
      the budget will still retry.*
      *Since PT-21a1 (ADR-0250) the allowance, 3, 10 or 30 from the
      period's plan alone, and the pure decision are written; nothing
      counts, stores or runs them yet. Not done: PT-21a2 to PT-21d2
      build the rest, and PT-21c amends this item (C-31).*
- [ ] **Bound how long an attempt may run before it is treated as failed.** An
      attempt left `PROCESSING` by a provider that never answers, or
      `OUTPUT_INGESTING` by an output copy that keeps failing (that state is
      resumable on purpose, so a storage fault is never recorded as the
      provider's), never ends, so Transaction K never settles its request
      and the customer's Unit stays held (ADR-0083, *Not decided here*).
      Whether such an attempt ends, after how long, and as which state, is not
      decided. Must be settled before generation is activated.
      *Now that the sender prepares attempts (GS-7c-2b, ADR-0098), the same
      holds for an attempt waiting `QUEUED` whose preparation is refused, on
      every pass, for a reason that may pass (ADR-0097 Decision 2), such as a
      model not restored or storage that does not answer: it is prepared again
      each time and holds its Unit. So does one whose signed URL storage keeps
      issuing with less than 300 seconds left (`SOURCE_URL_STALE`), and one
      admitted for a provider no sender is built for (`OTHER_PROVIDER`): both
      write nothing and wait.*
- [x] **Stop the legacy executor's discovery from offering orchestrated
      attempts (GS-7).** `findNextQueuedForPreparation` and its claim read the
      legacy `state` column, which no orchestration writer moves: every
      orchestrated attempt stays legacy `QUEUED` from admission, including one
      Transaction L cancelled before submission (ADR-0084, *Not decided
      here*). Were that executor run, it would claim such a row and send it
      outside the paid-submission gate. Nothing in production constructs it.
      Before any executor runs orchestrated attempts, its discovery must
      exclude them or read the orchestration state. *Planned for GS-7c, the
      pull request that sends orchestrated attempts (ADR-0094). Done in
      GS-7c-1 (ADR-0096 Decision 1, no migration): discovery, the claim
      (before the asset lock, after it, and at its compare-and-swap) and the
      park act only on a `QUEUED` row with no orchestration state.*
- [x] **Start each scene in the commit that admits its first attempt
      (GS-7).** Admission (`admitAttemptWithin`) does not move the scene, and
      Transaction K settles an initial request only under a `GENERATING`
      scene, refusing one under a `PENDING` scene as `SHAPE_CONFLICT`
      (ADR-0083 Decision 3). A step that admitted attempts without
      starting their scenes would leave such a failure unsettled and its
      Unit held. Transaction L closes that shape either way (ADR-0084
      Decision 2). *GS-4's start step admits no attempt: it leaves the job
      `RESERVED` until the concurrent-job limit lets it run (ADR-0052
      Decision 7), so the first admissions belong to GS-7's launch step,
      planned for GS-7b. GS-7a (ADR-0094) builds what that commit admits: one
      route for the job, and each scene's prompt and price. Done in GS-7b
      (ADR-0095 Decision 5, no migration): the launch commit moves the job and
      every scene to `GENERATING` and admits each scene's first attempt in the
      same transaction, or writes nothing.*
- [x] **Make the test provider's clips at its route's sizes (GS-6).** The
      test route's catalog entry records Normal as generated at 720p and HQ at
      1080p, with no upscale (ADR-0090 Decision 4), but the fake provider makes
      no clip yet: it answers with a made-up address and no bytes. GS-6's clip
      must be made at the attempt's native size, or the entry claims a size
      nothing was generated at. *Done in GS-6 (ADR-0092, no migration): the
      test provider's studio makes each clip at the request's aspect ratio and
      native size, from the composition profile's raster table.*
- [ ] **Release a started job that can never launch (GS-7).** A job waiting
      for the concurrent-job limit holds its Units `RESERVED` (the approved
      plan's Design 6). One that can never run, for instance because no route
      serves its quality any more, must not hold them indefinitely (ADR-0052
      Decision 19). Nothing launches a job yet, and nothing constructs the start
      step outside tests until GS-10. *Planned for GS-7d. The launch planner
      (GS-7a, ADR-0094) names why a job cannot be planned with a fixed code;
      some pass, such as a rate that cannot be read now, and some never will,
      such as a scene with no prompt. GS-7d decides which release the Units.
      Since GS-7b (ADR-0095 Decision 3) a waiting job whose Property was
      deleted is never launched and is passed over in the order, so it no
      longer holds back its organization's other jobs, but it still holds its
      Units until GS-7d. Any other job that cannot launch does hold them back,
      since the launch is strict oldest-first, and the candidate query offers
      organizations by their oldest waiting job, so once a pass's window is
      filled by organizations whose oldest job cannot launch, no other
      organization's job is offered (ADR-0095 Decision 7). GS-7d must remove a
      job that can never launch from the head of its queue, and GS-9's pass
      must keep refused jobs from using up its window.*
      *Done for a job's own rows in GS-7d-1 (ADR-0099, no migration): a
      waiting job whose Property is deleted (the product owner's decision of
      2026-10-29: at once), whose frozen facts the planner refuses before any
      catalog, or whose rows are not as the start wrote them, fails and its
      Units are released in one commit. The launch runner ends a deleted
      Property's waiting jobs, found by a query of their own, and any launch
      candidate that can never launch, which frees the head of its queue. A
      job refused for a frozen fact or its shape is found only as a launch
      candidate, so it is ended only when its organization has a place and a
      subscription; until then it holds its Units. Still open: a job refused
      for a route, a price or a rate keeps waiting with its Units held, and
      holds back its organization's queue (the next item); a waiting job whose
      hold is not `RESERVED` or one of whose requests has an attempt, which
      only a writer other than the start and the launch can make, is neither
      launched nor ended and holds back its queue too; and GS-9's pass must
      keep such jobs from using up its window.*
      *GS-9a (ADR-0105, no migration) builds the means for the window:* the
      candidate query reads after a `{ createdAt, generationJobId }` cursor
      and each pass returns `next`. Still open: the pipeline command (GS-9c)
      must carry it, as the submission's (the item on the submission window
      below).
- [ ] **Bound how long a waiting job refused for configuration may hold its
      Units.** A waiting job the planner refuses for VTaVision's own
      configuration or for timing (`NO_ROUTE`, `AMBIGUOUS_ROUTE`,
      `NO_CURRENT_PRICING`, `AMBIGUOUS_CURRENT_PRICING`, `NO_FX_RATE`) is not
      ended (ADR-0099 Decision 1): it can launch once the configuration is
      fixed. Until then it holds its Units, and, the launch being oldest first,
      its organization's later jobs. Whether it ends after some time, and
      whether a fault of ours that never clears is then a failure the customer
      is not charged for, is not decided. Must be decided before generation is
      activated. Since GS-9a (ADR-0105) such a job no longer keeps other
      organizations' jobs from being offered, once the pipeline command carries
      the launch window's cursor; it still holds its own organization's.
      Since GS-13c-1 (ADR-0123) the start refuses a storyboard no route can
      make, so `NO_ROUTE` and `AMBIGUOUS_ROUTE` come only from a route table
      or catalog changed between the start and the launch, or from a job
      started before GS-13c-1.
- [ ] **Release a change to the prompt's fixed rules only when no job
      waits.** Editing `PRESERVATION_RULES` or `SYSTEM_NEGATIVE_CONSTRAINTS`
      makes every admitted, unexecuted generation's frozen prompt fail to
      render (ADR-0020: a re-admission event, failed closed). For a job still
      waiting, that is `SCENE_PROMPT_UNRENDERABLE`, and the next launch pass
      ends it and releases its Units (ADR-0099 Decision 1): no one is charged,
      but every waiting video of every customer must be started again because
      of a change of ours. How such a change is released (drained first, or
      announced) is not decided; it must be before generation is activated.
- [ ] **End an orchestrated attempt the gate will never authorize (GS-7d).**
      A gate refusal writes nothing, so an attempt refused for good, such as
      one whose Property was deleted or whose photo was deleted or is
      unrecoverable (`SOURCE_INVALID`, ADR-0096), or a price no contract will
      cover again, stays `QUEUED` under a `GENERATING` job, and Transaction K
      never settles its request: the customer's Unit stays held (ADR-0052
      Decision 19). A photo changed but still usable is prepared again and
      passes, so it is not such a case. Which refusals end the attempt, as
      which state, and under which lock, is not decided. *Planned for GS-7d;
      GS-7c-2a (ADR-0097) builds the ending of preparation's terminal
      refusals, which the sender calls from GS-7c-2b. Its discovery passes
      over a deleted Property's attempts, so they no longer
      fill a pass ahead of attempts that can be sent, but they would hold
      their Units, even once their photos are asked to be deleted, until
      GS-7d.* *Done for a deleted Property in GS-7d-2 (ADR-0100, no
      migration): the sender ends such an attempt before its window, and one
      the gate refuses as deleted since discovery at once,
      `CANCELLED_PRE_SUBMISSION` with `PROPERTY_DELETED`, behind the
      cost-admission lock with the Property held; K then releases the Unit.
      A photo gone or unrecoverable is ended by preparation (GS-7c-2a), on
      the next pass when the gate refused it first. Still open: the gate's
      other refusals for good, a price no contract will cover again
      (`PRICING_INELIGIBLE`) or an attempt not in a shape to cross the
      boundary (`ATTEMPT_NOT_ARMABLE`), which still write nothing; and how
      long an attempt refused for configuration (no authorized route, the
      Safety Guard's pause, no revenue figure) may hold its Unit, which must
      be decided before generation is activated.*
- [x] **End a deleted Property's video already at the provider or being
      assembled.** The product owner decided on 2026-10-29 ("すぐ戻す") that
      a deleted Property's unfinished videos end at once and return their
      Units. GS-7d-1 (ADR-0099) ends a waiting job, and GS-7d-2 (ADR-0100) a
      generating job while one of its attempts still waits before
      submission. A `GENERATING` job whose attempts are all at the provider,
      or a job in `SCENES_READY`, `COMPOSITION_PENDING`, `COMPOSING` or
      `DELIVERABLE_VALIDATING`, is not ended: nothing downstream reads the
      Property, so it still delivers and its Unit is consumed. Planned as a
      follow-up, GS-7d-3, to be proposed; the provider cost of an attempt
      already sent would be VTaVision's (ADR-0083 Decision 1).
      *GS-7d-3 approved by the product owner on 2026-10-29 ("承認"). GS-7d-3a
      (ADR-0102) ends a launched job in `GENERATING`, `SCENES_READY` or
      `COMPOSITION_PENDING` whose Property was deleted, its Unit released in
      the same commit; the launch runner ends them before its launches.
      A job whose hold is on reconciliation is ended once the hold is
      restored, or failed by Transaction K once it is released. GS-7d-3b
      (ADR-0103) stops a job in `COMPOSING` or `DELIVERABLE_VALIDATING` at
      publication: Transaction G holds the Property `FOR SHARE` behind the
      cost-admission lock and, finding it deleted at a first video, publishes
      nothing, fails the job and releases its Unit, as a cycle with no usable
      video settles. Done. Whether a deleted Property's delivered video may
      be regenerated stays with *Decide what a deleted Property's existing
      video projects allow*.*
- [ ] **Decide whether a regeneration counts against the concurrent-job
      limit, and whether it waits for a place.** ADR-0052 Decision 7 limits
      concurrent customer video Jobs; nothing decides whether regenerating a
      video already delivered is one, though the customer already has a video
      then. Revision start moves a delivered job to `GENERATING` in one commit
      without consulting the limit. A job in `REVISING`, or in `GENERATING`
      after a revision, is counted today because its state cannot be told
      apart from a first generation's; that counting is provisional (ADR-0094
      Decision 2). Nothing runs revision start today; decide before paid
      regeneration is wired. Revision start neither checks the limit nor takes
      the launch lock (ADR-0095 Decision 1), so every revision started while
      its organization is at the limit holds a place beyond it; if a
      regeneration counts, revision start must check the limit under the
      launch lock.
- [ ] **Decide whether a duplicate job blocks its organization's queue.** One
      project may not have two identical requests at work at once (the
      active-request index), so a job of the same storyboard as one still
      generating is refused at launch (`SAME_REQUEST_RUNNING`, ADR-0095
      Decision 6) and waits for the first to end. The launch is strict
      oldest-first, so the organization's later jobs wait behind it. Decide
      whether such a job is passed over, or whether the start refuses a second
      start of a storyboard already generating, before the launch runs for
      customers.
- [ ] **Reserve the launch's generic edges.** The generic job and scene
      transitions still allow `RESERVED → GENERATING` and `PENDING → GENERATING`,
      which the launch commit owns since GS-7b (ADR-0095 Decision 8): a generic
      caller could start a job with no attempt, or a scene whose request never
      started. Nothing in production constructs those repositories, but
      integration tests build fixtures with the two edges. Move those fixtures
      to the launch commit or direct seeding, then add both edges to the
      reserved lists.
- [ ] **Decide which route a job takes when more than one could serve it.**
      The launch planner sends a whole job by one route and plans nothing
      (`AMBIGUOUS_ROUTE`) when several qualify (ADR-0094 Decision 3). With
      production's tables this happens only for Normal at 1080p, a pairing the
      start never makes (H3 Max and OpenVideo both serve it); the test route
      has one route per quality. ADR-0033's default model is one candidate
      answer, but being the default was not decided as being the preference
      between two executable routes. Decide before a second route serves a
      pairing the start makes.
- [ ] **Measure the start commit on the production database before
      activation.** The start copies a storyboard in one transaction under
      Prisma's default 5-second limit, at about six statements per scene; a
      90-scene storyboard starts in well under a second on the local test
      database (ADR-0087 Decision 6). A start that overran because of its own
      size would overrun again on every retry, so the time of the longest
      storyboard must be measured where the database is reached over a
      network, and the copies batched if it comes near the limit.
- [ ] **Decide what closes a cancelled job's open scenes.** Transaction L
      closes only a `FAILED_TERMINAL` job's (ADR-0084, *Not decided here*). A
      job `CANCELLED` before it generated may leave `PENDING` scenes; nothing
      cancels a job today.
- [x] **Serve the customer's video from storage (GS-12).** The download route
      reads a whole object into memory and names its content type from the
      key's extension; a deliverable's key has none, and a video may be
      hundreds of megabytes (ADR-0085, *Not decided here*). Preview and
      download need a streamed response with the video's own content type,
      over the shared folder now and over Google Cloud Storage in production.
      *Built in GS-12a (ADR-0115, no migration): the storage port reads a
      byte range as a stream, the shared folder streams from the file it
      opened, and the route serves one range and a customer's video as
      `video/mp4`. The production adapter, when built, must implement the
      port's `readObject` (see *Build the Google Cloud Storage adapter*).*
      *RD-3b (ADR-0157) implements it in the Google Cloud Storage adapter.*
- [ ] **Remove what a killed process leaves in the shared folder.** An upload
      a crashed worker never completed or aborted, a staged file a killed
      process never moved, and the empty folders a deleted key leaves stay in
      the folder (ADR-0085, *Not decided here*). Deleting the folder starts
      over; nothing in production uses it.
- [x] **Move the execution preflight's failures onto the orchestration
      state.** `failQueuedPreflight` (Phase 4C-2B, ADR-0027) records a refused
      attempt in the legacy `state` column and leaves its orchestration state
      `QUEUED`, so an orchestrated attempt that fails preflight has not ended
      in the vocabulary Transaction K reads, its request is never settled, and
      the customer's Unit stays held (ADR-0083, *Not decided here*). The state
      machine already has `QUEUED -> FAILED_*` and
      `QUEUED -> CANCELLED_PRE_SUBMISSION`. Must be built before generation is
      activated. *Since GS-7c-1 (ADR-0096 Decision 1) `failQueuedPreflight`
      leaves an orchestrated attempt alone: it writes nothing and answers
      `null`. Ending an orchestrated attempt's terminal preparation refusal in
      its orchestration state is planned for GS-7c-2. Built in GS-7c-2a
      (ADR-0097, no migration), and called by the sender from GS-7c-2b: a
      `TERMINAL` refusal, by the canonical disposition, ends the attempt
      `QUEUED → CANCELLED_PRE_SUBMISSION` with the reason as its code, behind
      the cost-admission lock, and K settles it. `QUEUED → FAILED_*` is refused by the schema without a boundary
      instant. A `RETRYABLE` refusal leaves the attempt `QUEUED` to be
      prepared again, which the item on bounding how long an attempt may run
      now covers.*
- [ ] **Decide whether a photo changed while its URL is signed ends an
      orchestrated attempt.** Preparation's `ASSET_SOURCE_CHANGED` is
      `TERMINAL` in the canonical table (ADR-0027), so once the sender calls
      the GS-7c-2a ending, such an attempt ends and its Unit is released
      (ADR-0097 Decision 2). The gate's
      `ASSET_SOURCE_CHANGED`, the same change found after preparation, leaves
      the attempt `QUEUED` to be prepared again (ADR-0096). A `READY` photo
      has no production route into re-processing (ADR-0029), so neither is
      expected; if one appears, the two should agree. Changing the table also
      changes the legacy park.
- [ ] **Keep attempts that cannot be sent from filling the submission
      window (GS-7c-2b, GS-9).** Discovery is one window over every
      organization, oldest first (ADR-0097 Decision 1). An attempt left
      `QUEUED` by a preparation refusal that may pass, or by a gate refusal
      that writes nothing (a hard pause, an ineligible price, a route not
      authorized), is offered again on every pass; once a window's worth of
      them are the oldest, no newer attempt in any organization is found, so
      one organization's incident would stop every other's. The pass must
      move past them, as the launch must past jobs that cannot launch
      (ADR-0095 Decision 7). Must be settled before generation is activated.
      *GS-7c-2b (ADR-0098 Decision 6) builds the means:* discovery reads after
      a `{ createdAt, id }` cursor and each pass returns `next`. Still open:
      the pipeline command (GS-9) must pass each `next` to the following pass,
      and stop only after a whole cycle, from the oldest until a pass returns
      `next: null`, in which nothing was sent or ended, since a full window of
      waiting attempts sends and ends nothing while newer ones wait behind it;
      and at once on a pass that reports `stopped`.
- [ ] **Decide whether a refusal the deployment causes ends a customer's
      attempt.** `PROVIDER_IDENTITY_MISMATCH` and
      `MODEL_DELIVERY_PLAN_CHANGED` are `TERMINAL` (ADR-0027) but come from
      the deployment's model catalog, not the customer's photo or request.
      Once the sender calls the ending (GS-7c-2b), a worker with a
      misconfigured catalog, or an older worker during a rollout, would end
      every attempt it prepares, and Transaction K would fail those jobs,
      releasing their Units; only an operator could recover them (ADR-0052
      Decision 20). Whether such a refusal ends the attempt or leaves it for a
      correctly configured worker is not decided (ADR-0097 Decision 2). Must
      be settled before generation is activated.
      *GS-7c-2b (ADR-0098):* the runner now calls the ending for both. An
      attempt admitted for another provider is passed over before it is
      prepared (`OTHER_PROVIDER`, nothing written), so a worker for another
      provider never ends one; a misconfigured catalog, or an older catalog
      during a rollout, still would.
- [ ] **Build Unit accounting per ADR-0053.** *Ledger foundation built in
      Phase 6A (ADR-0055):* non-carrying period-bound blocks, the
      eligibility-first order (see the two items below) and renewal-period
      binding frozen on the reservation. *UP-1 (ADR-0066) shows what is left on
      the Units page. UP-2 (ADR-0067) records a customer-approved purchase and
      grants its block in one transaction. UP-3 (ADR-0068) lets a `billing.manage`
      holder buy a package from the purchase screen. UP-4 (ADR-0069) lists the
      period's purchases on the Units page and exports invoice-paid purchases
      for invoicing. UP-5 (ADR-0070) lets an operator cancel a mistaken
      purchase, withdrawing its unused Units.* **Still unbuilt:** renewal scheduling that opens periods,
      no automatic overage at the purchase boundary, and no cancellation after a
      paid Provider submission.
- [ ] **Check the approved package prices against the provider cost floor**
      once a provider route is verified (ADR-0067 Decision 1). The package
      price formula takes a profitability floor derived from provider cost;
      the catalog carries the approved ADR-0053 Decision 2 prices with no floor
      applied, because no route is verified and paid activation is BLOCKED. If a
      verified route's cost puts any approved price below its floor, the price
      goes back to the product owner rather than being raised in code.
- [x] **Decide how a purchase made in error is corrected** — **DECIDED and
      built (UP-5, ADR-0070).** The product owner decided on 2026-10-19 and
      revised it the same day: only VTaVision's own mistake is free. A
      purchase VTaVision made by mistake is cancelled whenever it is found:
      its unused Units are withdrawn, its used Units stay used, and it is not
      invoiced, used Units included. A purchase the customer made by mistake
      is charged, unless it is cancelled within 10 hours of its approval with
      none of its Units used. An operator judges whose mistake it was and
      runs `cancel-unit-purchase --fault`, which records the cancellation,
      audited, under the period's lock; a withdrawn block funds no new
      reservation; the export marks the purchase cancelled with nothing to
      invoice; the Units page says so. A purchase already invoiced is
      refunded or offset by hand. *Before: ADR-0067 Decision 2 kept a
      purchase and its block as permanent evidence, and UP-4 (ADR-0069
      Decision 7) listed a credited purchase again; the recommendation put to
      the product owner, an audited credit with the Units left in place, was
      not the one chosen.*
- [x] **Build a quality-tagged additional-Unit ledger.** *Built in Phase 6A
      (ADR-0055): `unit_add_on_blocks`, quality-locked at the schema level by a
      composite foreign key; an HQ block on a plan that sells none is refused.*
      ADR-0053 Decision 2.
      Each add-on block carries the quality it was bought at, and the ledger must
      be able to **refuse** an ineligible block rather than treat added Units as
      one pool. No conversion, exchange, refund or substitution path may exist.
- [x] **Build eligibility-first reservation and consumption.** *Built in Phase
      6A (ADR-0055): multi-source allocation per the CTO's Option A, frozen at
      reservation, all-or-nothing, settled with the reservation by Transaction G
      and every release path.* ADR-0053
      Decision 3: eligible Base Unit → oldest eligible add-on → newest eligible
      add-on, FIFO *within* the eligible quality class, with the included HQ
      ceiling (1 / 5 / 10) enforced as a counter **inside** the Base pool. An HQ
      request with no eligible entitlement must fail cleanly and legibly —
      reserving nothing, consuming nothing, and never falling back to a Normal
      block.
- [ ] **Build project rename, settings change and deletion**, with changed
      settings treated as new generation conditions and existing outputs retained
      as historical versions.
- [ ] **Build the Google Cloud Storage adapter** behind the existing
      `ObjectStorage` port, without the domain depending on Google Cloud SDK
      types, and establish GCS's absence-versus-permission semantics as the S3
      equivalent was established in Phase 5B.
      *It must implement the port's `readObject`, a byte range of an object
      as a stream read only as it is sent, that holds nothing open once it is
      read or cancelled (ADR-0115).*
      *RD-3a (ADR-0156) writes every operation but `readObject`, over the
      Cloud Storage JSON API through gaxios, with no Google Cloud SDK
      anywhere. Absence is proved by a list in the bucket, which answers
      `404` for the bucket alone; permission is left to the first
      deployment (see* Open in RD-3a*). RD-3b is to add `readObject`, and
      RD-3c to wire the adapter in.*
      *RD-3b (ADR-0157) adds `readObject`: the object's size and generation
      first, then that generation's bytes as a stream taken only as it is
      sent, let go at its end, on cancel and on failure. RD-3c is to wire the
      adapter in.*
      *RD-3c (ADR-0158) adds the token Google's store asks for, from the
      metadata server, and keeps every request from a proxy. RD-3d
      (ADR-0159) is to wire the adapter in.*
      *RD-3d (ADR-0159) wires the adapter into the web app. The worker's
      seams are RD-4's.*
      *RD-4a (ADR-0160) gives it the worker's reader and first-wins write,
      not yet given to the worker; RD-4b is to add the staging sink's
      upload.*
      *RD-4b (ADR-0161) adds the staging sink's upload, one resumable
      upload; RD-4c is to give the development pipeline the view.*
      *RD-4c (ADR-0162) gives the development pipeline the view, on the
      emulator. Part 2 is to give the worker Google's store.*
- [x] **Remove `REVIEWER` from the role vocabulary** where it survives in code
      or schema, and confirm nothing gates final-video delivery on an approval.
      Source-photo review becomes `analysis.review`. *Done in Phase 6C
      (ADR-0057): migration 19 recreated `Role` and mapped `REVIEWER` to
      `VIEWER`; source-photo review checks `analysis.review`; a shape test keeps
      `REVIEWER` out of every production source file.*
- [ ] **Build the approved role-template grant matrix.** ADR-0052 Decision 10 now
      fixes every template's grants and its role-fixed Scope. Decide whether defaults are
      stored as rows or derived from the matrix, and make a stored copy
      reproducible from it. `disclosure.none` and `video.share` must be
      unreachable by role assignment alone, and MFA enforcement must stay
      capability-based so `BILLING` is covered through `billing.manage`.
      *Built in Phase 6C (ADR-0057): the matrix is derived from code, not stored
      as rows, and pinned cell for cell against the ADR table; no template grants
      `disclosure.none` or `video.share`. **Still unbuilt:** MFA enforcement for
      `billing.manage` holders.* *MFA-1 (ADR-0065) works out who must use MFA,
      `billing.manage` included, and MFA-3 enforces it (Decision 15).*
- [ ] **Enforce the role grant ceilings and protected authority.** ADR-0052
      Decision 10. Every authorization mutation must answer "may *this actor*
      grant *this*?", not merely "does the actor hold `permission.manage`?":
      `OWNER` assigns any role, `ADMIN` only `MANAGER`/`CREATOR`/`VIEWER`, and
      `permission.manage` / `billing.manage` / the `OWNER`,`ADMIN`,`BILLING` role
      assignments / ownership-equivalent changes / anything touching the last
      `OWNER` are `OWNER`-only. *Role-assignment ceiling built in Phase 6C
      (ADR-0057) on invitation, acceptance, role change and removal. **Still
      unbuilt:** the `OWNER`-only grant of `permission.manage` and
      `billing.manage`, which needs individual grants.* *Individual-grant
      ceiling built in Phase 6D (ADR-0058): `permission.manage`, `billing.manage`
      and `disclosure.none` are `OWNER`-only to grant and revoke; an `ADMIN`
      grants only to `MANAGER`/`CREATOR`/`VIEWER` members and only what it holds.*
- [ ] **Prevent self-escalation across every grant path.** Direct role change,
      individual grant, group membership, group permission and Scope
      manipulation must each be ceiling-checked — the additive group model is the
      obvious loophole and must not be one. A refused escalation attempt is an
      audited event, not a silent no-op. *Direct role change, invitation and its
      acceptance built in Phase 6C (ADR-0057), each refusal audited as
      `member.role_change_refused`. **Still unbuilt:** the individual-grant,
      group and group-permission paths.* *Individual-grant path built in Phase
      6D (ADR-0058), each refusal audited as `permission.grant_refused`. **Still
      unbuilt:** the group and group-permission paths.* *Group-membership path
      built in Phase 6F (ADR-0060): adding or removing a member asks the
      role-assignment ceiling of the member's role, each refusal audited as
      `group.change_refused`. **Still unbuilt:** the group-permission path.*
      *Group-permission path built in Phase 6G (ADR-0061): giving or taking a
      group permission, adding or removing a member of a group that carries
      any, and deleting such a group are each checked as a direct grant or
      revocation to every member reached, under a lock on the group row, each
      refusal audited as `group.change_refused`. **Still unbuilt:** Scope
      manipulation (Property assignment).*
- [ ] **Confirm the Phase 6C choices ADR-0052 did not make** (ADR-0057). None
      changes any member's access today; each matters once individual grants
      exist. (1) Existing `REVIEWER` members and invitations became `VIEWER`, the
      least-privileged template. (2) Creating a video project and composing its
      storyboard check `video.generate`; starting or refreshing a source-photo
      analysis checks `asset.upload` — the ADR names no permission for these.
      (3) Starting a scene checks `video.generate` **and** `unit.consume`.
- [ ] **Confirm the Phase 6D choices ADR-0052 did not make** (ADR-0058).
      (1) A non-`OWNER` grants or revokes only a permission it effectively holds.
      (2) Individual grants survive a role change; effective permissions
      recompute from the new role with the `property.create` ceiling applied.
      (3) Granting `property.create` to a `VIEWER` or `BILLING` member is refused
      rather than stored as an ineffective row. (4) A repeated grant is a no-op;
      revoking an absent grant is `NOT_FOUND`.
- [ ] **Confirm the Phase 6F choices ADR-0052 did not make** (ADR-0060).
      (1) Adding or removing a group member follows the role-assignment
      ceiling: an `ADMIN` changes only `MANAGER`, `CREATOR` and `VIEWER`
      members, never itself, and no role below `ADMIN` changes anyone, even
      with `group.manage`. (2) A group name is required, trimmed, at most 100
      characters and unique within its organization by exact match; renaming
      to the current name changes nothing. (3) Group memberships survive a
      role change. (4) A repeated addition changes nothing; removing a member
      who is not in the group is `NOT_FOUND`. (5) Leaving the organization ends
      a member's group memberships with no `group.*` audit entry; its
      `member.removed` entry records the removal.
- [ ] **Confirm the Phase 6G choices ADR-0052 did not make** (ADR-0061).
      (1) `permission.manage` and `billing.manage` may be carried by a group,
      but only an `OWNER` can give them, take them away, or change the
      membership of a group that carries them; the narrower alternative would
      forbid both on groups. (2) Changing a group's permissions needs
      `permission.manage`, not `group.manage`. (3) An `ADMIN` cannot delete a
      group whose deletion would take away a permission it could not revoke
      directly. (4) Group permissions survive a member's role change; the
      `property.create` ceiling keeps applying. (5) Leaving the organization
      ends group-derived permissions with no `group.*` entry; its
      `member.removed` entry records it. (6) A repeated grant to a group
      changes nothing; taking away a permission the group does not carry is
      `NOT_FOUND`.
- [ ] **Confirm the Phase 6H choices ADR-0052 did not make** (ADR-0062).
      (1) When a responsible user leaves the organization, its Properties
      become unassigned; the removal is not blocked, and `member.removed`
      records how many. (2) Any member but `BILLING` may be chosen as a
      responsible user; a later role change keeps an existing assignment.
      (3) An `OWNER` or `ADMIN` who chooses nothing leaves both assignments
      unset, with no default to the creator. (4) A `MANAGER` in no group cannot
      create a Property; one in several groups must name one. (5) Reassignment
      needs the `OWNER` or `ADMIN` role, not a permission. (6) An assignment
      that changes nothing writes nothing.
- [ ] **Confirm the Phase 6I choices ADR-0052 did not make** (ADR-0064).
      (1) A Property out of reach, and anything under it, is answered exactly
      as one that does not exist (`404`, or an empty list), never `403`.
      (2) An out-of-reach answer is not audited, as a cross-tenant `404` is
      not. (3) Reach is read when the member is authorized: an action already
      authorized completes, and a signed URL already issued stays valid until
      it expires (10 minutes for an upload, 5 for a download). (4) A `MANAGER`
      is judged by its groups only, even for a Property it is the responsible
      user of.
- [ ] **Decide what a deleted Property's existing video projects allow**
      (found in Phase 6I-2, ADR-0064 Decisions 5 and 9). Since 6I-2 a deleted
      Property takes no new video project and lists none. A project created
      before the deletion can still be read and composed through the
      storyboard paths, and generation admission accepts its storyboard if it
      is fresh; the worker then treats its photos, awaiting deletion, as
      unrecoverable sources (`execution-source.ts`). The pages under
      `/properties/{id}` show a deleted Property as not found. ADR-0052 does not say whether those projects should be
      refused too, or stay reachable until retention removes them. *Since
      GS-4c the whole-video start answers such a project as not found
      (ADR-0088 Decision 1): its photos could not be generated from, so a
      start would only reserve Units for a job certain to fail; the start
      commit checks it again under its lock, so a deletion saving at the same
      moment is not missed. Reading, composing and single-scene admission are
      unchanged.*
      *Amended in PT-3c: customers can now delete a Property
      (ADR-0202), so this is reachable by them. The pages answer a
      deleted Property as not found, but the download route still signs
      a link to its delivered video, uncounted (`download.test.ts`).*
- [x] **Build authenticator-app MFA and recovery codes** (ADR-0052 Decision 18,
      ADR-0065), in four pull requests approved on 2026-10-15. *MFA-1 built the
      foundation: migration 25, TOTP, the sealed secret, recovery codes, who
      must use MFA, and `MfaService` with audit. MFA-2 added the security page
      (set up, move to a new device, new recovery codes, turn off when
      optional) and the code step at sign-in. MFA-3 made it mandatory: someone
      who must use MFA and has not set it up reaches only set-up and sign-out
      (Decisions 15 to 17). MFA-4 added an organization's requirement for all
      members, changed by an `OWNER` or `ADMIN` (Decisions 18 and 19).*
- [ ] **Confirm the MFA choices ADR-0052 did not make** (ADR-0065 Decision 11).
      (1) MFA is checked once per sign-in. (2) No grace period once it is
      mandatory. (3) A grant to someone without MFA is allowed; MFA is required
      from their next request. (4) Mandatory in any organization means MFA for
      every sign-in. (5) Five wrong codes end a sign-in; ten recovery codes of 16
      characters. (6) An `OWNER` or `ADMIN` changes the organization-wide
      requirement. (7) A session that passed MFA may move it to a new
      authenticator, which issues new recovery codes. (8) MFA is turned off with
      a current authenticator code, not a recovery code. Choices 1 to 6 were
      approved with the plan on 2026-10-15; 7 and 8 were added in MFA-1.
- [ ] **Decide what MFA leaves open** (ADR-0065). (1) Operator-assisted
      recovery for someone who has lost both their device and their recovery
      codes; since MFA-3 this can lock any `OWNER` out of their organization. (2) Re-sealing every secret under a new `MFA_SECRET_KEY`; today a
      changed key makes existing set-ups unusable. (3) Whether turning MFA on,
      moving it or turning it off should end the user's other sessions. Since
      MFA-2, turning it on asks the other sign-ins for a code; moving it or
      turning it off leaves them signed in. (4) The
      five-wrong-codes guard is per sign-in, so until rate limiting exists
      (ADR-0054 Decision 5) a person with the password can sign in again and try
      more codes; rate limiting should ship before MFA is relied on in
      production. *Done in RD-7d (ADR-0171): wrong codes, authenticator or
      recovery, are limited per account across sign-ins (5 per 15 minutes,
      then a growing wait); the per-sign-in five stays.*
      (5) Turning MFA on asks for the signed-in session only, not
      the password again (ADR-0052 Decision 10 adds no step-up), so someone
      holding another person's session, on an account without MFA, could turn
      it on and lock them out. (6) Without `MFA_SECRET_KEY`
      someone with MFA on cannot finish signing in, and since MFA-3 no one who
      must use MFA can sign in (ADR-0065 Decision 14). The readiness probe
      reports the missing key since MFA-3 (Decision 17); what remains is
      deciding whether the web app should refuse to start without it. *Settled
      by the product owner on 2026-11-16 with the production readiness plan,
      and done in RD-2a (ADR-0151): a production start refuses without it.* (7)
      Whether members should be told, other than at their next request, when an
      organization turns on its MFA requirement; there is no email-sending
      service (MFA-4).
- [x] **Commit each membership change together with its audit entry.** Done
      in Phase 6E (ADR-0059): invitation, acceptance, role change and removal
      each write their rows and audit entry in one transaction, in the
      repository.
- [x] **Make the last-`OWNER` check race-free.** Done in Phase 6E (ADR-0059):
      demoting or removing an `OWNER` locks the organization's `OWNER`
      memberships (`FOR UPDATE`, in `userId` order), counts them and writes in
      one transaction. A role change or removal also applies only while the
      member still holds the role its ceiling was checked against, and an
      invitation leaves `PENDING` exactly once.
- [ ] **Refuse a second pending invitation of the same email atomically.** The
      pending-invitation check (Phase 6C) is a read, so two concurrent
      invitations of one email to one organization can both be created. Each
      acceptance is still checked, so this creates no access. Closing it needs a
      partial unique index on (`organizationId`, `email`) where `PENDING`, that
      is, a migration.
- [x] **Create an organization in one transaction.** Organization creation
      (`POST /api/organizations`, reachable today) writes the organization, the
      founding `OWNER` membership and `organization.created` in separate steps.
      A crash between them leaves an organization no one belongs to (which no
      one can reach) or one created unaudited. The same repository pattern as
      ADR-0059 closes it. *Done in AT-2 (ADR-0127): one repository transaction
      writes all three, and a slug taken meanwhile by another organization is
      looked for again, up to three attempts.*
- [ ] **Guard organization creation against a double submit.** The creation
      form (`POST /api/organizations`) is a plain form post. Each request that
      arrives creates an organization, so a form sent twice creates two
      (`acme`, `acme-1`), and since AT-2 (ADR-0127 Decision 2) that holds even
      when the two requests overlap. Disabling the button once sent, or an
      idempotency key carried by the form, would make a second send create
      nothing.
- [ ] **Find a free organization slug without reading one slug at a time.**
      Organization creation tries the name's slug, then `-1`, `-2` and so on,
      one read each (ADR-0127 Decision 2). Every name with no ASCII letter or
      digit, such as a Japanese name, becomes `org`, so the hundredth such
      organization reads a hundred slugs before it is created, and
      simultaneous creations collide on the same next slug. The slug appears
      on no page and in no address; a random suffix, or one read for every
      taken suffix, would end both.
- [x] **Make email verification mandatory** (ADR-0052 Decision 18). *AT-3a
      (ADR-0128, migration 33) built where a verified address is recorded,
      the 24-hour one-time link and the service that sends and checks it,
      dormant. Remaining (AT-3b): sign-up sends the link, the verify page, the
      guard that keeps an unverified account on it, and the browser tests
      reading the outbox. AT-3b must also refuse at sign-up an email mail
      cannot be sent to (`isDeliverableEmailAddress`), which could otherwise
      never be verified; cap the length of a token its route accepts (a mailed
      one is 43 characters); and, before the guard ships, confirm no
      production database holds users, who would all read as unverified.*
      *Done in AT-3b (ADR-0129, no migration): sign-up refuses an address
      `isDeliverableEmailAddress` refuses and mails a link; a sign-in whose
      address is not verified sees only the verify page, which sends the link
      again; the link verifies with one press; a token over 128 characters is
      refused before lookup; no production database holds users (ADR-0129
      Decision 6); the browser tests open the link from the outbox.
      Production still cannot send it: see "Choose the production email
      service".*
      *Amended in RD-6d (ADR-0168): production can send it over SMTP once a
      service is chosen.*
- [ ] **Take back an account someone else made with your address.** Anyone
      can sign up with an address that is not theirs. Opening the link needs
      no sign-in (ADR-0129 Decision 3), so if the address's owner presses
      the button in that email, the other person's account is verified. The
      email and the page say to ignore it unless you created the account.
      The owner then cannot sign up ("Email is already registered"). Password
      reset (AT-4) is the way back, and it must end every session, as the
      approved plan says. AT-4 must also decide what happens when the other
      person has set up MFA on the account, which a reset alone does not
      remove. *AT-4b-2 (ADR-0132) built the reset: it ends every session and
      keeps MFA, as the approved plan says, so the owner is asked for a code
      they do not have. That case needs the operator-assisted MFA recovery
      under "Decide what MFA leaves open" (1); until then this stays open.
      AT-4c (ADR-0133) added the reset pages.*
- [ ] **Clear a verified address when it changes.** A verification is bound to
      the address it was sent to (ADR-0128). No product path changes a user's
      email today; whichever is added must set `emailVerifiedAt` back to null
      in the same transaction, or the new address reads as verified.
- [x] **Register an account in one transaction.** Sign-up
      (`AuthService.register`, reachable today) writes the user, the
      credential and `user.registered` in separate steps. A failure between
      them leaves an account with no password, which no one can sign in to
      and whose email can never register again, or one created unaudited. The
      same repository pattern as ADR-0059 and ADR-0127 closes it; AT-3b, which
      changes sign-up, is the natural place. *AT-3b left it out to stay
      reviewable: it changes what follows a registration, not its writes.
      AT-4, which writes credentials for password reset, is the next place.*
      *Done in AT-4a (ADR-0130, no migration): `UserRepository.register`
      writes the user, its password and `user.registered` in one
      transaction, and an email taken meanwhile is answered "Email is
      already registered".*
- [ ] **Delete used and expired account links.** `account_links` rows stay
      after they are used or expire (ADR-0128). They verify nothing, but the
      table grows with every link sent. Deleting them needs a scheduled job,
      which stays blocked until production scheduling is authorized
      (ADR-0054 Decision 7).
- [x] **Let an address be invited again once its invitation expires** — found
      in AT-5's review (ADR-0134). Only an acceptance attempt marks an
      invitation `EXPIRED`, so one nobody opened stays `PENDING` past its
      expiry. The members page neither lists it nor counts its seat, but
      `MembershipService.invite` refuses a new invitation while one is
      `PENDING` (`findPending` reads the status alone), so the address can
      never be invited again; the one-pending-invitation index AT-6 adds
      would make that a hard conflict. AT-6 must treat a lapsed invitation as
      not pending: mark it `EXPIRED` in the transaction that writes the new
      one, or leave it out of the check and the index. *Done in AT-6a
      (ADR-0135 Decision 2): the inviting transaction marks the address's
      expired invitation `EXPIRED` before it checks, and `findPending` is
      gone.*
- [x] **Make acceptance take the organization's lock before it counts** —
      found in AT-6a's review (ADR-0135). AT-7 rebuilds acceptance with a
      seat check that counts members only. Two acceptances racing for the
      last seat would both pass a check made without a lock, so acceptance
      must lock the organization's row `FOR NO KEY UPDATE`, as inviting
      does, and count in the same transaction that writes the membership.
      *Done in AT-7a (ADR-0137 Decision 2): the acceptance locks the row,
      then counts the members and writes the membership in one
      transaction; two acceptances racing for the last seat make one
      member.*
- [x] **Audit every role, permission, group and Property-assignment change**,
      recording the acting user, so a ceiling violation is both preventable and
      detectable after the fact. *Role, individual-permission and group changes
      audited (Phases 6C, 6D, 6F), each committed with its change (ADR-0058,
      ADR-0059, ADR-0060). **Still unbuilt:** group-permission and
      Property-assignment changes.* *Group-permission changes audited in Phase
      6G (ADR-0061), each committed with its change. **Still unbuilt:**
      Property-assignment changes.* *Done in Phase 6H (ADR-0062): a Property's
      creation with its initial assignments, every assignment change and every
      refused assignment are audited, each change committed with its entry.*
- [ ] **Build permanent technical-failure terminal settlement.** ADR-0052
      Decision 19. *Built for the deliverable failure points in GS-1
      (ADR-0082): a `BLOCKED` composition and an `INVALID_MEDIA` (on-plan or
      off-plan) or `INTEGRITY_MISMATCH` verdict fail an initial generation's
      job and release its reservation, or return a replacement to the
      customer's video, in their own commit, identically.* *Built for the
      provider-side failure points in GS-2a (ADR-0083): a sweep, Transaction
      K, settles a scene request whose attempts all ended, the newest without
      a video (a refusal, a provider failure, an unresolved submission),
      failing an initial
      generation and releasing its Unit or rolling a regeneration back to the
      customer's video, identically whichever way the attempt ended.*
      *Built for the failed job's other scenes in GS-2b (ADR-0084): a sweep,
      Transaction L, closes each open scene of a failed job once nothing of it
      is at the provider, cancelling an attempt still waiting to be sent, for
      Transactions H and K alike.*
      ***Still unbuilt:*** *an attempt that never ends, which keeps its
      request out of Transaction K and its scene open, and an attempt that
      fails preflight (items below); the release of a paid regeneration's or a charged disclosure change's
      own reservation, and the disclosure-change count, built with them;
      Transaction G's defects and a claim refused as `UNSUPPORTED_TARGET`,
      which write no terminal row (ADR-0082, "Not decided here"). And a
      replacement that fails after a scene regeneration was delivered leaves
      that scene's delivered pointer on the new rendition and its
      regeneration right counted, while the customer keeps the earlier video:
      an open decision gate below.* The
      original item: A failed initial generation, paid regeneration or
      disclosure/logo recomposition must terminally settle and **RELEASE** the
      reservation, never `CONSUMED` and never left pending; a failed regeneration
      or recomposition must preserve the previous valid deliverable as current; a
      failed recomposition must not increment the disclosure-change count; and
      `BLOCKED` / `INVALID_MEDIA` / `INTEGRITY_MISMATCH` must settle identically
      for billing. Includes choosing whether an existing domain state represents
      this or a new one is required — **the ADR deliberately does not pick one.**
      It must also reach a version Transaction G refuses with
      `DISCLOSURE_NOT_DRAWN` or `CLEAN_MASTER_NOT_RECORDED` (ADR-0080
      Decision 4): its job stays `DELIVERABLE_VALIDATING` and an initial
      generation's reservation stays `RESERVED`, as for Transaction G's other
      defects, until this or operator recovery exists. Only development data
      or a row altered by hand can be in that state today. Since DS-6b
      (ADR-0081 Decision 4) a composer mistake would reach it too: a video
      that is not its planned size or length is an `INVALID_MEDIA` verdict,
      whose reservation stays `RESERVED` until this is built.
      *Amended in PT-16b (ADR-0244): a defect Transaction G throws while
      a validation pass works on a version, its own or the
      settlement's, is now recorded once in `work_defects` with the
      version, its organization and the code. A version refused with
      `DISCLOSURE_NOT_DRAWN` or `CLEAN_MASTER_NOT_RECORDED` is not
      offered by discovery, so it is never caught, leaves no record and
      stays held and unnamed; a verdict such as `INVALID_MEDIA` is not
      a defect and records nothing. The hold is unchanged.*
- [ ] **Build operator recovery tooling.** ADR-0052 Decision 20 plus ADR-0054
      Decision 6: an internal-only privilege reachable by no customer role, the
      original `BLOCKED` row and terminal verdict left immutable, a **new**
      recovery cycle rather than a re-queue, the enumerated audit fields, and
      per-row transactional/CAS-safe action with per-row eligibility
      re-evaluation. **No global per-cause revert.** It must also reach
      composition work left `PENDING` or `RUNNING` under a profile the running
      build does not carry, and a version planned under a disclosure mode it
      does not draw: discovery no longer offers either and the claim refuses
      both (ADR-0077 Decision 4), so without this tooling the job stays
      `COMPOSING` or `COMPOSITION_PENDING`. Only development data can be in
      that state today. It must also reach composition work held by a defect,
      such as a stored video found without its Clean Master
      (`CLEAN_MASTER_MISSING`, ADR-0078 Decision 4), which is re-claimed and
      fails again every lease period. And it must reach a version validation
      discovery no longer offers and Transaction G refuses, one whose
      composition drew no disclosure or whose Clean Master is not recorded
      (ADR-0080 Decisions 4 and 5): its job stays `DELIVERABLE_VALIDATING`
      and its reservation `RESERVED`. The same holds for a `VALID` verdict
      whose stored facts are off its plan, which discovery no longer offers
      and Transaction G refuses (ADR-0081 Decision 3); only a row altered by
      hand, or one written by a fake validator before DS-6b, can be one. And
      it must reach work whose failure cannot settle because its reservation
      contradicts its job (`RESERVATION_NOT_SETTLEABLE`, ADR-0082 Decision 2):
      the block or verdict rolls back, and the work is re-offered and repeated
      every lease period, re-encoding or re-probing each time. And it must
      reach a scene request Transaction K refuses for its shape or its
      reservation (`SHAPE_CONFLICT`, `RESERVATION_NOT_SETTLEABLE`, ADR-0083
      Decision 3): the candidate query never offers it again, so its job stays
      `GENERATING` and an initial generation's Unit held until an operator
      acts. Nothing in production can produce one today.
      *Amended in PT-16b (ADR-0244): a defect repeated every lease
      period, such as `CLEAN_MASTER_MISSING` or
      `RESERVATION_NOT_SETTLEABLE`, now leaves one record in
      `work_defects` naming its step, subject and code, so that work
      can be found; work or a version discovery no longer offers is
      never caught and leaves none. The repetition is unchanged.*
- [x] **Make a composition defect findable before composition is activated.**
      The runner isolates a defect per candidate and reports only a `failed`
      count (ADR-0050); nothing durable names the row or the defect's code, so
      an operator cannot tell which deliverable is held, or why. Record the
      composition's id and the code where an operator can read them, without
      a storage key, signed URL or provider payload. *The same holds for the
      validation sweep, which isolates its candidates since DS-6a (ADR-0080)
      and reports a defect's code in that pass's report only: a version
      Transaction G refuses is held, unnamed, until an operator acts.* *Since
      GS-1 the same holds for a settlement defect (ADR-0082): the validation
      sweep reports its code, the composition sweep only counts it.*
      *Since PT-16a (ADR-0243, migration 39) the table exists:
      `work_defects`, insert-once and kept, closed codes only. Nothing
      records a defect in it until PT-16b, and nothing reads it until
      PT-16c.*
      *Done in PT-16b (ADR-0244): the composition plan, composition and
      the final validation record each defect they catch, their own or
      the settlement's, once, with the job or version, its organization
      and the code, and no key, URL or payload. A version or work that
      discovery no longer offers is never caught, leaves no record and
      stays unnamed until an operator acts. The operator's listing
      command is PT-16c's.*
      *Amended in PT-16c (ADR-0248): `list-work-defects` lists them,
      auditing each organization listed; development and CI databases
      only until its own role and job exist ("Open in PT-16c").*
- [x] **Record which plan an organization is on, and renew its periods.**
      *Built in Phase 6B (ADR-0056): one `organization_subscriptions` row per
      organization (plan, channel, anchor, commercial reference; Enterprise
      sales-assisted only), monthly periods derived from the anchor, and
      on-demand idempotent renewal through the Phase 6A ledger with no scheduler.*
      *Since UP-1 (ADR-0066) an operator command provisions a sales-assisted
      subscription and the Units page reads it.* No application code renews a
      period yet.
- [ ] **Replace the plan-provisioning command with an operator console** that
      has its own sign-in. The command of ADR-0066 records the operator's name as
      declared, not authenticated: anyone with the database credentials can
      write any name. ADR-0054 Decision 6.
      *Amended in PT-16c: `list-work-defects` declares its operator the
      same way (ADR-0248 Decision 5).*
- [ ] **Build subscription billing, cancellation and plan changes.** ADR-0053
      Decisions 1A, 3A and 3B: monthly Stripe recurring billing with automatic
      renewal; cancellation effective at period end with no proration; the refund
      exceptions that remain owed; immediate upgrade charging the full unprorated
      difference (*since 2026-10-28 the upgraded plan is charged pro-rata for
      the month and the old plan's unused days are not credited, ADR-0093*)
      with the base-Unit ceiling **replaced minus Base Units consumed** (*for
      the month of the switch, since 2026-10-28, the old plan's plus the new
      plan's for the days charged, rounded down, ADR-0093*);
      downgrade at renewal, schedulable only once membership fits, with no
      deletion of content or users and no automatic seat purchase; and
      sales-assisted Enterprise transitions represented without
      a Stripe subscription object.
- [ ] **Enforce `billing.manage` on every commercial mutation** (ADR-0053
      Decision 5A): Unit packages, seats, storage add-on, upgrade, downgrade,
      cancellation, and any other charge-changing action. `ADMIN`'s
      `billing.view` must not authorize any of them, and any existing storage
      add-on authorization built on the superseded "OWNER/ADMIN" rule must be
      reconciled.
- [ ] **Separate member management from seat purchase, and forbid implicit
      charges.** Adding a member when no seat remains must fail and require an
      explicit seat purchase by a `billing.manage` holder; reaching the storage
      limit must never auto-purchase storage; no member-management or upload
      action may create a charge implicitly. Explicit commercial actions remain
      available to any `billing.manage` holder, including an `ADMIN` an `OWNER`
      has explicitly granted it.
- [ ] **Build mid-period add-on purchase** (ADR-0053 Decision 5A): immediate
      seat and storage entitlement activation, first-period proration, renewal
      transition to the full monthly amount, and purchase audit/evidence.
- [ ] **Build downgrade scheduling with the membership-fit rule** (ADR-0053
      Decision 3B): validate membership against the next-period entitlement
      before scheduling, warn the administrator how many users must be removed,
      block member growth past the pending entitlement, recalculate when the
      downgrade is cancelled or changed, and never select, delete or deactivate
      users or buy seats.
- [ ] **Distinguish free from charged recomposition** (ADR-0052 Decisions 9
      and 13): no Unit reservation or consumption for logo-only changes or
      disclosure changes 1–3; a combined disclosure + logo change counted once;
      validation must never turn a free recomposition into a charge.
- [x] **Build Property-rooted Scope enforcement** (ADR-0052 Decision 10):
      durable Property → responsible user and Property → zero-or-one group
      relationships and user → group memberships (*user → group memberships
      built in Phase 6F, ADR-0060*); the `GROUP` union predicate
      and the `OWN` assignment predicate; child-resource reachability inherited
      from the Property; reassignment and membership-change effects; no
      authorship-based row authorization; no implicit scope widening through
      individual grants; tenant-safe row-level checks throughout. *Property →
      responsible user and Property → group built in Phase 6H (ADR-0062).
      **Still unbuilt:** the predicates and their enforcement on every content
      path (6I).* *The `GROUP` and `OWN` predicates, reassignment and membership
      changes taking effect on the next request, no authorship-based
      authorization and no widening by grants, built in Phase 6I-1 (ADR-0064)
      on the Property and photo paths.* *Done in Phase 6I-2 (ADR-0064):
      analyses and their review, video projects, storyboards and generation
      admission inherit their Property's reach.*
- [x] **Build Property assignment and role-fixed Scope** (ADR-0052 Decision
      10): `OWNER`/`ADMIN`-only Property reassignment; creation-time assignment
      rules by creator role — `MANAGER` responsible user fixed to the creator
      and group validated as exactly one of the creator's current groups (never
      ungrouped), `CREATOR` responsible user fixed to the creator and group
      fixed to unset, `OWNER`/`ADMIN` same-organization validation; the fixed
      role → Scope mapping with no standalone Scope mutation; Scope derived on
      role change without rewriting assignments; grants never widening Scope;
      and audit evidence for every Property creation (organization, Property,
      creating user and role, initial responsible user and group, timestamp),
      assignment change and role change. *Built in Phase 6H (ADR-0062): the
      creation-time rules, `OWNER`/`ADMIN`-only reassignment and the audit
      evidence. Role changes already rewrite no assignment and grants never
      touch them. **Still unbuilt:** applying the role → Scope mapping when
      authorizing content (6I).* *Applied on the Property and photo paths in
      Phase 6I-1 and on every other content path in Phase 6I-2 (ADR-0064).*
- [x] **Enforce the `property.create` capability ceiling** (ADR-0052 Decision
      10): effective-permission calculation that combines template, direct and
      group grants and then applies the role ceiling, so `property.create` is
      never effective for `VIEWER` or `BILLING` from any source; grant
      validation that does not present a direct `property.create` for those
      roles as a supported configuration; and tests covering direct and
      group-derived grants for both roles. *Direct grants built in Phase 6D
      (ADR-0058): refused at grant time and filtered from the effective set.
      **Still unbuilt:** group-derived grants.* *Done in Phase 6G (ADR-0061
      Decision 2): a group's `property.create` is never effective for a
      `VIEWER` or `BILLING` member.*
- [ ] **Validate storage blocks on downgrade** (ADR-0053 Decision 3B): refuse
      to schedule a downgrade while next-period blocks exceed the target cap;
      require explicit scheduled cancellation of the excess; while the downgrade
      is pending, reject any block purchase or cancellation reversal that would
      push next-period blocks over the target cap; never cancel blocks or the
      downgrade automatically; compute next-period entitlement; apply the existing
      over-quota rule to actual bytes after renewal.
- [ ] **Build repeatable storage blocks** (ADR-0053 Decision 4): block-count
      representation; recurring charge = active blocks × price; immediate
      prorated block purchase; per-plan cap enforced at purchase (Standard 2 /
      150 GB, Premium 5 / 450 GB; Enterprise contract-governed, no guessed
      constant); per-block renewal cancellation; quota re-evaluation after any
      block or plan change; over-quota data retained, never auto-deleted.
      *Amended in PT-1 (ADR-0194 Decision 6): not a launch gate. The
      product owner moved the block to the billing plan (Q11).*
- [ ] **Build quality-aware charged disclosure recomposition** (ADR-0052
      Decision 9): preserve the original video's quality, apply the
      eligibility-first order for it, count Base Units used for HQ against the
      HQ ceiling, and refuse the charged change when no eligible Unit exists.
- [ ] **Build scheduled additional-seat reductions** (ADR-0053 Decision 5A):
      validate current membership against the post-cancellation entitlement
      before scheduling; block member additions and invitations past the pending
      next-period entitlement; transition the seat quantity at renewal with no
      proration; audit the commercial mutation; and never silently remove or
      deactivate members or repurchase seats. Enterprise changes route to the sales-assisted path rather than
      changing a contract amount automatically.
- [ ] **Build the authenticated-webhook producer and the mandatory polling
      fallback** for `ReconciliationResolutionObservation` (ADR-0054 Decision 4),
      with verification, replay safety, deduplication, tenant resolution from
      stored prediction records, and normalization into the provider-neutral
      contract before any durable mutation. Polling must run even when webhooks
      work, and must be restart-safe.
- [ ] **Build support tooling for the approved response targets** (ADR-0053
      Decision 11) — enough inquiry tracking to measure an initial response
      against staffed hours and business days, without attaching the uptime SLA
      credit schedule to it.
- [x] **Build the billing-cycle revenue reader for the Cost Safety Guard**
      (decided 2026-10-27, *Decision gates — CLOSED*): the plan's monthly price
      plus the period's uncancelled Unit purchases, tax-exclusive; Enterprise
      unknown until its contracted price is recorded. *Done in GS-5b
      (ADR-0091, no migration): `billingCycleRevenueYen` is the rule, and the
      gate's session reads it from the cycle's entitlement period on the
      gate's own transaction (`readBillingCycleRevenueWithin`). Plan prices are not versioned, so a price change would change
      an open period's revenue (ADR-0091 Decision 4). Where an Enterprise
      contracted price comes from was decided on 2026-10-28 (ADR-0093) and is
      listed next.*
- [x] **Record an Enterprise organization's contracted monthly amount, and
      count it as its cycle's revenue** (ADR-0093 Decision 2). The
      plan-provisioning command (ADR-0066) takes the agreed monthly amount for
      an Enterprise plan and records it with the subscription, audited; the
      revenue reader counts it as the cycle's plan revenue. The amount is
      entered tax-exclusive (decided 2026-10-28, *Decision gates — CLOSED*).
      Needs a migration. Planned as a small PR after the generation-to-preview
      plan.
      *Amended in PT-9c2: the owner answered PT-9's Q2 on 2026-12-02
      (ADR-0207): built now, as PT-9d1 (recorded, at least ¥1) and
      PT-9d2 (counted), and the Units page shows the agreed amount once
      recorded (PT-9d3). Until PT-9d1 and PT-9d2 merge, Enterprise is
      not provisioned in production.*
      *Amended in PT-9d1: recorded (ADR-0208, migration 38): the
      command requires `--monthly-amount-yen` for Enterprise, compares
      it on replay and audits it. The lowest amount, ¥1, is the
      owner's answer (ADR-0207, Q2(b)); it is enforced in the domain's
      `provisionRefusal` (`AGREED_MONTHLY_AMOUNT_YEN.min`), which the
      command reads, so every caller meets it. The database's own bound
      is 0, a technical one, and the highest is the column's limit.
      Counting it is PT-9d2's, which closes this item.*
      *Done in PT-9d2 (ADR-0208, "Built in PT-9d2"; no migration):
      `billingCycleRevenueYen` counts an Enterprise cycle as its
      recorded amount plus its non-cancelled Unit purchases, and
      `readBillingCycleRevenueWithin` reads the amount from the
      subscription of the period's organization. With no amount the
      cycle stays unknown and the guard keeps pausing. The guard stays
      dormant (ADR-0054 Decision 7). The Units page is PT-9d3's.*
      *Amended in PT-9d3 (ADR-0209; no migration): the Units page shows
      an Enterprise organization's holders of `unit.view` and
      `billing.view` its recorded amount in place of the ¥298,000 list
      price (ADR-0207, Q2(c)).*

### Decision gates — OPEN

Seven gates: one found by the Phase 6A gap analysis
(`docs/phase-6a-gap-analysis.md`), one by Phase 6B (ADR-0056), two by GS-1
(ADR-0082), one by GS-5b (ADR-0091), one by AT-1 (ADR-0126), one by AT-5
(ADR-0134). **None may be guessed.** Every other gate is closed and recorded
below.

- [ ] **Choose the production email service** — from AT-1 (ADR-0126); does
      not block the accounts-and-team plan, whose emails go to the development
      outbox, refused in production. *Blocks launch since AT-3b (ADR-0129):
      every account must verify its address, so without a service no one can
      use production.* Production has no `EmailSender`, so a
      production build cannot send the verification link ADR-0052 Decision 18
      requires, nor a password reset or an invitation. Which service sends
      VTaVision's email, from which domain, with what sender authentication
      (SPF, DKIM, DMARC), and where its credential is kept (ADR-0054 Decision
      5) must be settled before launch; the service then implements the one
      method of `EmailSender`.
      *Amended in RD-6a (ADR-0166): an SMTP sender exists, not yet used,
      so the chosen service must take submission over SMTP with a login
      and TLS (port 465, or 587 with STARTTLS); the service, its domain,
      its sender authentication and where its credential is kept are
      still open.*
      *Amended in RD-6d (ADR-0168): the web app sends through the SMTP
      sender when `SMTP_HOST` is set; `EMAIL_FROM` must be on the domain
      the service's DKIM and DMARC cover, and `SMTP_EHLO_NAME` a name of
      that deployment's. The service, its domain and where its credential
      is kept are still open.*

- [ ] **Decide whether a failed replacement gives back the scene regeneration
      right that started it** — does not block GS-1, whose rollback changes no
      regeneration right. Transaction F counts the customer's right and moves
      the scene's delivered pointer to the new rendition when the regenerated
      scene is delivered. If the replacement video made from it then fails
      composition or validation, GS-1 returns the customer to the earlier
      video and leaves both: the right stays counted and the pointer stays on
      the new rendition. When the failure came from that rendition's own bytes
      (`SOURCE_INTEGRITY_MISMATCH`, `SOURCE_BYTES_LIMIT_EXCEEDED`), every later
      revision plans it again and fails the same way, until the scene is
      regenerated once more. A regeneration that fails before its scene is
      delivered spends no right (its request ends `FAILED_TERMINAL`; "a right
      is spent when a usable rendition reaches the customer",
      `generation-regeneration-entitlement.db.test.ts`), so today whether the
      right comes back depends on which stage failed, which ADR-0052 Decision
      19 may forbid. Whether the right comes back and the
      pointer returns must be settled before scene regeneration is offered to
      customers, together with the regeneration price gate below.

- [ ] **Decide whether a video delivered by operator recovery consumes a Unit**
      — does not block GS-1, which builds no recovery. ADR-0052 Decision 19
      releases a failed initial generation's Unit, and Decision 20 lets an
      internal operator recover it as a new cycle. Since GS-1 the failed job is
      `FAILED_TERMINAL`, which has no outgoing edge, so a recovery is a new job,
      and a new job reserves a Unit. Whether the recovered video, once
      delivered, consumes the customer's Unit (they asked for it and receive
      it) or is free (VTaVision's failure, already released) is not decided.
      Must be settled before operator recovery is built.

- [ ] **Decide what a customer regeneration costs in Units** — does not block
      Phase 6A, which builds no regeneration pricing and does not treat today's
      free regeneration as commercial policy. Today one job entitlement covers an initial generation and up to
      two per-scene user regenerations, and a replacement publication consumes
      nothing; ADR-0052 Decision 4 says customer-requested content regeneration
      consumes additional Unit(s). Whether a per-scene regeneration costs the
      scene's Units, the whole video's, or one Unit is undecided, and must be
      settled before paid regeneration is built.
- [ ] **Decide what happens to a self-service renewal whose payment fails** —
      does not block Phase 6B, which provisions no self-service subscription from
      a payment and wires no caller. Renewal today opens the period containing an
      instant for any provisioned subscription, which is right for sales-assisted
      contracts. No approved decision covers dunning: whether a failed monthly
      charge withholds the new period's Units, grants them during a grace window,
      or suspends generation, and when the subscription ends. Must be settled
      before self-service Stripe billing is built.
- [ ] **Decide whether plan prices are versioned** — from GS-5b (ADR-0091);
      does not block the test route. The reader prices a period's plan at the
      catalog's current price, so a future change to a plan's list price would
      change the revenue of a period already open. Must be settled before a
      plan price changes. *Where an Enterprise organization's contracted price
      comes from, the other half of this gate, was decided on 2026-10-28
      (ADR-0093 Decision 2, CLOSED below).*

### Decision gates — CLOSED

Thirty-eight decisions: the two gates from the first PR review, eight recorded
with them, the two raised by the exact-head review of those closures, the
`disclosure.none` grant authority that synchronizing the grant ceiling exposed,
in-flight Mode C, commercial-mutation authority, the Clean Master,
additional-seat cancellation, mid-period purchases, downgrade fit,
charged-recomposition quality, logo-only recomposition, repeatable storage
blocks, storage blocks on downgrade, Scope semantics, Property assignment
authority, role-fixed Scope, and the three closed last — the `property.create`
capability ceiling, fixed `MANAGER`/`CREATOR` creation-time assignments and
protected group deletion — from the Phase 6A gap analysis, multi-Unit
reservation funding, from the Unit purchase proposal, when an
invoice-paid organization can use purchased Units, from GS-5, what a
billing cycle's revenue is, and, on 2026-10-28, how a mid-month upgrade is
charged, that it credits nothing, that its Base-Unit ceiling is pro-rated,
where an Enterprise organization's revenue comes from and that its amount is
entered tax-exclusive (ADR-0093), and, on 2026-11-11, that an organization may
invite before its plan starts (ADR-0135).
**Each is settled as policy**; the implementation work each
one creates is listed in the section above.

- [x] **Whether an organization may invite before its plan starts — CLOSED
      (it may, up to the plan's seats).** Chosen by the product owner on
      2026-11-11 (decision card, option 「許可してマージ」, which read:
      「開始日前でも契約プランの人数(3/10/30人)まで招待できる形で、PR #159を
      mainに取り込み、AT-6b(招待画面)に進みます。」). Raised by AT-5
      (ADR-0134): a subscription whose first period starts later is neither
      "no plan" nor a started one. Its included users are its seats, and
      inviting costs nothing (ADR-0135 Decision 1). Built in AT-6a.

- [x] **How a mid-month plan upgrade is charged — CLOSED (the upgraded plan
      by the day, for that month).** Decided by the product owner on
      2026-10-28 in the CTO thread:
      「月の途中で切り替えた場合は、その月はアップデートしたプランを日割りで請求。」
      From the day of the switch to the end of that billing month the
      upgraded plan is charged by the day. This replaces ADR-0053 Decision
      3B's "full difference … do not prorate" for upgrades (ADR-0093
      Decision 1); the rest of Decision 3B, downgrade included, stands.
      The old plan's unused days are not credited, and the Base-Unit ceiling
      is pro-rated alike (the next two entries). Nothing builds plan upgrade
      yet.

- [x] **Whether an upgrade credits the old plan's unused days — CLOSED (it
      does not).** Decided by the product owner on 2026-10-28 in the CTO
      thread: 「アップグレードした月は前のプランの残り日数は差し引きません。」
      The old plan's price for the month, already billed, stands in full; the
      upgraded plan's pro-rated days are charged on top (ADR-0093 Decision 1).

- [x] **Whether an upgrade's Base-Unit ceiling is pro-rated — CLOSED (it is,
      added to the old plan's).** Chosen by the product owner on 2026-10-28
      (decision card, option 「日割り」, which read: 「前のプランの Unit はそのまま、
      新プランの Unit を残り日数で日割りして足します(端数は切り捨て、HQ 上限も
      同じ)。」). For the month of the switch the ceiling is the old plan's Base
      Units plus the new plan's for the days charged, rounded down, less the
      Base Units consumed this period; the included HQ ceiling alike; from the
      next renewal the new plan's ceiling applies whole. This replaces ADR-0053
      Decision 3B's "replaced, not stacked" for that month (ADR-0093 Decision
      1). How a day is counted is to be proposed when plan upgrade is built.

- [x] **Where an Enterprise organization's revenue comes from, for the Cost
      Safety Guard — CLOSED (the contracted amount the operator records).**
      Decided by the product owner on 2026-10-28 (typed 「１、２はそれで決定。」,
      answering two questions in the CTO thread; the second's recommendation,
      「契約額を登録」, read: 「Enterprise を登録するときに合意した月額も入力し、
      安全装置はその額で計算します。」). When an operator provisions an
      Enterprise plan, the agreed monthly amount is recorded with it, and the
      Cost Safety Guard counts that amount as the cycle's plan revenue
      (ADR-0093 Decision 2). An Enterprise cycle with no recorded amount stays
      unknown and keeps pausing. The amount is entered tax-exclusive (next
      entry); implementation is listed above (*Record an Enterprise
      organization's contracted monthly amount*).

- [x] **How an Enterprise organization's contracted amount is entered —
      CLOSED (tax-exclusive).** Decided by the product owner on 2026-10-28 in
      the CTO thread: 「税抜で入力」. It is entered tax-exclusive, as the
      revenue rule counts every other figure (ADR-0091; ADR-0093 Decision 2).

- [x] **What a billing cycle's revenue is, for the Cost Safety Guard — CLOSED
      (the plan's monthly price plus Unit purchases).** Chosen by the product
      owner on 2026-10-27 (decision card, option "月額+Unit購入", the
      recommendation). A cycle's revenue is the plan's monthly price plus the
      Unit purchases approved in that period, both tax-exclusive (the card's
      words). Seats and storage blocks are not counted while they are not
      recorded, and an Enterprise organization's revenue stays unknown, so the
      guard keeps pausing, until its contracted price is recorded (both on the
      card). A cancelled purchase counts nothing: ADR-0070 withdraws it and
      invoices nothing for it. Payment fees were not part of the question: no
      card payment exists yet. The paid-submission gate (`safety-guard.ts`)
      compared revenue with cost but no ADR said what counted, and the only
      reader answered unknown, pausing every cycle. To be built by GS-5b, the
      revenue reader (*Implementation work* above).

- [x] **Multi-Unit reservation funding — CLOSED (Option A).** A reservation may
      span multiple funding sources. Allocation is eligibility-first across the
      whole quantity: available Base Units (for HQ, limited by both remaining
      Base capacity and the remaining included HQ ceiling), then eligible add-on
      blocks oldest → newest within the request's quality; partial Base capacity
      is used before any add-on; Normal and HQ blocks never substitute. The
      allocation set is frozen at reservation, consume and release act on it
      without reselecting, renewal and later purchases never rebind it, and
      reservation is all-or-nothing. Standard HQ jobs needing 2–3 Units cannot be
      admitted, with no Normal fallback. Phase 6A.
- [x] **When an invoice-paid organization can use purchased Units — CLOSED.**
      As soon as its `billing.manage` holder approves the purchase; the purchase
      is invoiced afterwards under the contract. Product owner, 2026-10-16, with
      the proposal's defaults: one package per approval, Enterprise packages
      through sales, HQ never offered on Standard, no cut-off near the end of a
      period (the expiry is shown before approval instead), and a plan from the
      operator command until self-service sign-up exists. ADR-0066 Decision 4;
      the purchase record and grant built in UP-2 (ADR-0067), the screen in
      UP-3 (ADR-0068), the purchase list and invoicing export in UP-4
      (ADR-0069).

- [x] **`property.create` capability ceiling — CLOSED.** Effective Property
      creation is limited to `OWNER`, `ADMIN`, `MANAGER` and `CREATOR`. A
      `VIEWER` or `BILLING` user never holds an effective `property.create` —
      not by direct grant, not through a group — because the ceiling applies
      after every grant source is combined; such a configuration is not
      supported. A `VIEWER` who needs to create gets an authorized role change.
      ADR-0052 Decision 10.
- [x] **`MANAGER`/`CREATOR` creation-time assignments — CLOSED.** A
      `MANAGER`'s Property has its responsible user **fixed** to the creating
      `MANAGER` and exactly one of the `MANAGER`'s current groups (automatic if
      one, chosen if several; never ungrouped, never another group). A
      `CREATOR`'s Property has its responsible user fixed to the creator and its
      group **fixed to unset** — a `CREATOR` selects no group, not even its own.
      `OWNER`/`ADMIN` creation is unchanged. ADR-0052 Decision 10.
- [x] **Group deletion — CLOSED.** **`OWNER`/`ADMIN`-only**, even where
      another role holds `group.manage`; deletion is a protected sub-operation
      with its own check, and the other group-management operations are not
      redefined. The deletion consequences are unchanged: members stay in the
      organization, group-derived access ends, Properties become ungrouped,
      content and child resources survive, audit history is retained, and
      `OWNER`/`ADMIN` may reassign. ADR-0052 Decision 11.
- [x] **Scope is fixed by role — CLOSED.** `OWNER`/`ADMIN`/`BILLING` →
      `ORGANIZATION`, `MANAGER` → `GROUP`, `CREATOR`/`VIEWER` → `OWN`. There is
      **no standalone scope change** for anyone, `OWNER` included; only a role
      change moves scope, under the role-assignment ceiling. Grants never change
      scope. A role change does not rewrite Property assignments. ADR-0052
      Decision 10.
- [x] **Property assignment authority — CLOSED.** Changing a Property's
      responsible user or group is an **`OWNER`/`ADMIN`-only** authorization
      mutation; `property.edit` alone is not enough. At creation: `OWNER`/`ADMIN`
      may set or leave both unset; a `MANAGER`'s and a `CREATOR`'s Property
      have the creator as responsible user (see the creation-time entry above
      for the fixed values). Creator identity is still not the `OWN` predicate.
      ADR-0052 Decision 10.
- [x] **Scope semantics — CLOSED.** The **Property is the authorization root**;
      children inherit its reachability, with no authorship-based ownership.
      `ORGANIZATION` = every Property in the organization (never cross-tenant);
      `GROUP` = Properties assigned to **any** of the actor's groups (union; a
      Property has zero or one group; ungrouped Properties are not reachable
      through `GROUP`); `OWN` = Properties **explicitly assigned** to the actor
      as responsible user — not created/uploaded/requested-by. Reassignment and
      membership changes take effect through the Property; audit history is not
      rewritten. Individual grants never widen scope. ADR-0052 Decision 10.
- [x] **Storage blocks on downgrade — CLOSED.** Premium → Standard cannot be
      scheduled while next-period blocks exceed 2; a `billing.manage` holder
      must explicitly schedule cancellation of the excess. Nothing is cancelled
      automatically. Only the block count must fit — stored bytes over quota
      after renewal keep the existing no-delete rule. Downgrade and block
      cancellation are separate mutations. ADR-0053 Decision 3B.
- [x] **Logo-only recomposition — CLOSED.** **Free**: no Unit reserved or
      consumed, no disclosure-change count increment; still validated before
      delivery, and a failure keeps the previous deliverable. A disclosure +
      logo change in one operation is **one** disclosure change; logo never adds
      a Unit. ADR-0052 Decisions 9 and 13.
- [x] **Storage add-on quantity — CLOSED.** A **repeatable +50 GB block**,
      charged at active blocks × ¥1,500/month. Caps keep each plan below the
      next plan's base: **Standard max 2 blocks / 150 GB**, **Premium max 5 /
      450 GB**, enforced by rejecting the purchase. Enterprise has no
      tier-derived cap and no invented maximum — its ceiling is contractual and
      Safety-Guard governed, not "unlimited". Cancellation is per block at
      renewal, no refund, no deletion. ADR-0053 Decision 4.
- [x] **Mid-period seat / storage add-on purchase — CLOSED.** Usable
      **immediately**, first charge **prorated** for the rest of the period,
      full monthly price from the next renewal; requires `billing.manage`;
      nothing auto-purchased. Cancellation unchanged (renewal-effective, no
      prorated refund). The storage add-on **is initial-release scope**; only its
      price is provisional. ADR-0053 Decision 5A.
- [x] **Downgrade over capacity — CLOSED.** A downgrade never takes effect in
      the current period and is **schedulable only once current membership fits**
      the next-period entitlement (target plan's included users plus remaining
      additional seats). Otherwise the administrator is warned how many users
      must be removed; nothing is selected, deleted or deactivated and no seat
      is bought. While pending, member growth past that entitlement is blocked,
      so renewal cannot arrive over capacity. ADR-0053 Decision 3B.
- [x] **Charged disclosure-recomposition Unit quality — CLOSED.** Uses the
      **original video's quality**, through the same eligibility-first order;
      a Base Unit used for HQ counts against the HQ ceiling; with no eligible
      Unit the charged change is **not performed** — no cross-quality use, no
      conversion, no free change. Failure settlement unchanged. ADR-0052
      Decision 9.
- [x] **Additional-seat cancellation — CLOSED.** Effective at the **next
      renewal**, never immediately; **no proration**; existing members stay
      active through the current period, but unused paid capacity above the
      next-period entitlement is given up once a reduction is scheduled. A reduction may be scheduled **only if current membership already
      fits** the post-cancellation entitlement; while it is pending, member
      growth past the next-period entitlement is blocked; at renewal the seat
      quantity drops and billing follows. No member is ever silently removed or
      deactivated and no seat is repurchased automatically. Enterprise follows
      its contract. ADR-0053 Decision 5A.
- [x] **Mode C in-flight behaviour — CLOSED.** Mode C conditions are **frozen at
      generation admission**. The admitted job's disclosure mode, Mode C consent,
      and the `disclosure.none` and organization-level eligibility used to admit
      it are immutable through delivery. Revoking `disclosure.none` or disabling
      organization-level Mode C while it runs affects **only generations admitted
      afterwards**: no pre-delivery re-check, no automatic C → A fallback, no
      Unit release for a later authorization change. ADR-0052 Decision 10.
- [x] **Commercial-mutation authority — CLOSED.** Any customer action that
      changes what the organization is charged requires **`billing.manage`** —
      `OWNER`/`BILLING` by default; `ADMIN` only via an explicit `OWNER` grant, never
      by role. Covers Unit packages, seats,
      the storage add-on (superseding "OWNER/ADMIN purchase and cancel"),
      Standard/Premium upgrade, downgrade and cancellation. Member management is
      separate from seat purchase and never creates a charge; nothing is
      auto-purchased; Enterprise stays sales-assisted; organization deletion is
      not a billing action. ADR-0053 Decision 5A.
- [x] **Recomposition after scene-video deletion — CLOSED.** One overlay-free
      **Clean Master** per deliverable — no burned-in disclosure or logo — is
      retained with its content's lifecycle (trash/recovery included, deleted at
      final physical deletion, subject to legal hold). Scene videos still delete
      after 30 days. The Clean Master is internal, excluded from customer quota,
      not customer-downloadable, consumes no Unit and is not billed. Later
      disclosure/logo changes recompose from it with **no provider call**.
      ADR-0052 Decision 17.

- [x] **`disclosure.none` grant authority — CLOSED.** A **protected permission**
      with **`OWNER`-only** grant and revoke authority. `ADMIN` may not grant,
      revoke, self-grant, or obtain it indirectly through its own
      authorization-management actions, and no lower role may grant or revoke
      it. It is **individual-only**: never via group permission, group
      inheritance, a role template or implicit Scope expansion, so group-based
      authorization is never a route to it. An `OWNER` may grant it to
      themselves, another `OWNER`, an `ADMIN` or another eligible individual
      user; holding it is a **use** privilege, not a delegation privilege. Mode C
      stays three-gate, organization enablement stays `OWNER`/`ADMIN` and
      authorizes no one by itself, and **no dual control** is required. Grant and
      revoke are audited (organization, affected user, acting `OWNER`, action,
      timestamp). **Revocation is prospective**: new Mode C initiations blocked;
      consent evidence, completed videos and audit history untouched. Always
      exercised by a mandatory-MFA actor; no step-up mechanism invented. ADR-0052
      Decisions 8 and 10.
- [x] **Grant authority and privilege self-escalation — CLOSED.**
      `permission.manage` is authority **within a grant ceiling**, not unlimited
      delegation. `OWNER` may assign every role; **`ADMIN` may assign only
      `MANAGER`, `CREATOR`, `VIEWER`** and may not assign or promote to `OWNER`,
      `ADMIN` or `BILLING`; `BILLING`/`MANAGER`/`CREATOR`/`VIEWER` have no
      role-assignment authority by default. **`OWNER`-only protected authority:**
      granting/revoking `permission.manage` and `billing.manage`,
      assigning/removing `OWNER`/`ADMIN`/`BILLING`, ownership-equivalent changes,
      and any operation affecting the last `OWNER`. **No self-escalation past the
      ceiling by any route** — direct role change, individual grant, group
      membership, group permission or Scope manipulation. `ADMIN` specifically
      cannot self-grant `billing.manage`, cannot re-grant `permission.manage`
      across the boundary, and cannot promote itself to `OWNER` or into
      `BILLING`. MFA rules unchanged and still capability-based, so `BILLING`
      stays mandatory-MFA. ADR-0052 Decision 10.
- [x] **Normal/HQ quality eligibility in the consumption order — CLOSED.**
      Add-on Units are **quality-locked**: a Normal add-on is Normal-only, an HQ
      add-on is HQ-only, and **nothing creates fungibility** — not price, not
      expiry pressure, not customer preference, and there is no conversion,
      exchange, refund or substitution. The order is **eligibility-first**:
      eligible Base Unit → oldest eligible add-on → newest eligible add-on, with
      FIFO applying **within** the eligible quality class, so skipping an
      ineligible block is not a FIFO violation. HQ may draw a Base Unit only
      while the plan's included HQ ceiling (**1 / 5 / 10**, *inside* the Base
      pool) remains. Standard cannot buy HQ add-ons, so a Standard organization
      that has spent its one included HQ entitlement has **no further HQ route**
      that period. ADR-0053 Decisions 2 and 3.

- [x] **Role-template permission and default-Scope mapping — CLOSED.** The
      approved matrix and each role's fixed Scope are ADR-0052 Decision 10.
      Each template's grant list there is exhaustive. `disclosure.none` and
      `video.share` are granted by no template; `permission.manage` is `OWNER` /
      `ADMIN`; `billing.manage` is `OWNER` / `BILLING`; `unit.consume` is
      `OWNER` / `ADMIN` / `MANAGER` / `CREATOR`. `BILLING` is MFA-mandatory as a
      consequence of holding `billing.manage`, not as a separate rule.
- [x] **Recovery-budget denominator — CLOSED.** Purchased additional seats do
      **not** raise it. `base-plan included-user slots × 1` → 3 / 10 / 30 per
      organization per renewal period, invariant to active users, purchased seats,
      purchased Units and temporary membership changes (ADR-0052 Decision 5).
- [x] **Standard/Premium contract term and billing cadence — CLOSED.** One-month
      auto-renewing, monthly Stripe billing, no minimum commitment. Enterprise is
      individually agreed (ADR-0053 Decision 1A).
- [x] **Annual-prepayment policy — CLOSED.** Not offered for Standard/Premium in
      the initial release, and **there is no platform-wide rule granting 5% (or
      any percentage) for annual prepayment.** Enterprise discounts are
      individually approved contract terms.
- [x] **Cancellation and refund baseline — CLOSED.** Standard/Premium
      cancellation is effective at period end, no proration, unused base and
      purchased Units not refunded, customer-choice cancellation is not a refund
      event. **Not a blanket no-refund clause:** duplicate billing, VTaVision
      billing errors, legally required refunds and applicable contractual
      remedies remain owed (ADR-0053 Decision 3A).
- [x] **Self-service plan upgrade/downgrade semantics — CLOSED.** Upgrade
      immediate, full unprorated price difference, base Units **replaced by the
      new ceiling minus Base Units consumed** (never stacked), purchased packages keep their
      original period. Downgrade at next renewal, no refund, no content deletion,
      no silent user deletion and no automatic seat purchase — and, as closed
      later, schedulable only once membership fits (ADR-0053 Decision 3B).
      *The upgrade charge is pro-rata for the month, with the old plan's
      unused days not credited, and that month's Base-Unit ceiling is the old
      plan's plus the new plan's for the days charged, since 2026-10-28
      (ADR-0093 Decision 1, above).*
- [x] **Permanent technical-failure settlement — CLOSED.** No technically valid
      Deliverable delivered ⇒ reservation **RELEASED**, never `CONSUMED`, never
      left pending; VTaVision bears the incurred cost; failure class does not
      change the bill (ADR-0052 Decision 19).
- [x] **Operator recovery semantics — CLOSED.** Internal operator privilege only,
      no customer role reaches it, terminal evidence immutable, recovery creates a
      new cycle, per-row mutation with per-row re-evaluation and audit, no global
      per-cause revert (ADR-0052 Decision 20; privilege under ADR-0054
      Decision 6).
- [x] **Support staffed hours and initial-response targets — CLOSED.** Weekdays
      10:00–18:00 JST excluding weekends, Japanese public holidays and the
      year-end/New Year closure; targets 2 business days / 1 business day / 4
      staffed hours / 1 business day. **Support SLOs, not SLA service credits**,
      and Sev1 monitoring outside hours is not 24/7 staffed support (ADR-0053
      Decision 11).
- [x] **Reconciliation evidence-source architecture — CLOSED.** Authenticated
      webhook primary, **mandatory polling fallback**, operator evidence
      break-glass only, all normalized into the provider-neutral contract; an
      unverifiable webhook is not authoritative evidence (ADR-0054 Decision 4).

### Implementation deltas — runtime code disagrees with the approved contract

Not documentation problems, and **not fixed by editing documentation.** Each must
be reconciled in a runtime work package.

- [x] **Reconciled in Phase 6A:** `CONTRACT_MONTHS`, `ANNUAL_PREPAYMENT_DISCOUNT_BPS`
      and both annual-prepayment functions are removed (ADR-0055 Decision 7). The
      original item, kept as evidence:
      **The runtime pricing code assumes every plan is a 12-month contract with a
      5% annual-prepayment discount.** `customer-plan-catalog.ts` defines
      `CONTRACT_MONTHS = 12` and `ANNUAL_PREPAYMENT_DISCOUNT_BPS = bps(500)`, and
      `customer-pricing.ts:annualContractRawPricing` computes an annual gross and
      a prepayment price from them. ADR-0053 Decision 1A makes Standard and
      Premium one-month, monthly-billed, with no prepayment discount, and makes
      Enterprise individually agreed. **ADR-0053 is authoritative; the code is the
      delta.** It was deliberately left unchanged by the documentation work
      package and **must be reconciled before commercial billing is activated.**
      No caller may treat those constants as a statement of what a Standard or
      Premium customer agreed to.
- [x] **`REVIEWER` survives in code or schema** where the role vocabulary is
      represented, and the Phase 3B near-duplicate UX still contradicts ADR-0052
      Decision 14. Both are listed in the implementation section above.
      *`REVIEWER` removed in Phase 6C (ADR-0057); the near-duplicate UX removed
      by ADR-0063 (2026-10-15).*

### Live-evidence gates — cannot be closed by documentation

- [ ] **Re-verify the AI provider before activation.** ADR-0054 Decision 2 lists
      the full set: commercial-use rights and terms, current pricing, 720p and
      1080p support, supported durations, the image-to-video contract,
      concurrency and rate limits, provider retention, webhook/auth mechanism,
      cancellation capability, actual output quality, observed failure rate,
      observed latency, Unit economics. **Only verified routes may be enabled.**
- [ ] **Set the minimum margin threshold for the Cost Safety Guard.** ADR-0054
      Decision 3 deliberately fixes no percentage. Needs measured provider cost,
      Google Cloud variable compute/storage/egress cost, payment-processing cost,
      retry/recovery expected cost, FX buffer and composition cost.
- [ ] **Validate the provisional additional-storage price** (¥1,500 / +50 GB)
      against measured production storage and egress economics before Commercial
      Launch. Approved only as a working figure.
- [ ] **Set the production scheduler's timing values from measurement**, not
      guesses: the stale-`SUBMITTING` threshold from observed p99 submission
      latency, the signed source-URL TTL from measured provider fetch behaviour
      with buffer, and cadence, batch size and worker concurrency from load and
      production-readiness testing. Reaffirmed by ADR-0054 Decision 4; the
      existing entries above for `staleSubmittingAfterMs` and the 600-second TTL
      remain the detailed records.
- [ ] **Set the polling interval and timeouts from measurement.** ADR-0054
      Decision 4 makes polling the mandatory authoritative fallback but
      deliberately fixes no cadence or deadline. The `WAVESPEED_POLL_*` values
      are live-evidence values, not constants to guess.
- [ ] **Verify the provider's webhook authentication contract against the live
      provider.** Until verified, that webhook is **not** authoritative
      completion evidence and polling is the normal authoritative path (ADR-0054
      Decision 4). This is part of the Decision 2 re-verification set and is
      called out separately because the whole webhook design depends on it.
- [ ] **Validate Standard/Premium monthly economics against the one-month,
      no-commitment, no-prepayment-discount contract** (ADR-0053 Decision 1A).
      The approved term removes the contracted revenue floor the runtime pricing
      code currently assumes, so churn exposure and per-month unit economics need
      measurement before Commercial Launch.
- [ ] **Counsel review before Commercial Launch** by counsel familiar with
      Japanese IT/SaaS and real-estate advertising: Terms of Service, Privacy
      Policy, Mode C consent wording, the responsibility boundary,
      pricing/Unit/refund rules, SLA, retention and deletion, IP and
      source-material warranties, and the subprocessor list. The purpose is to
      validate the responsibility boundary, **not** to make VTaVision an
      external-publication approver.
      *Amended in RD-10c (ADR-0176): FFmpeg's licensing (GPL, H.264) for
      the worker image's Debian build is a question for this review,
      before composition is activated.*
- [ ] **Publish and maintain a subprocessor list** (Google Cloud, Stripe, the
      active AI provider(s), email-delivery vendors, other material processors),
      with a formal update mechanism, and version Terms/Privacy/Consent so that
      who accepted which version and when is determinable.
- [ ] **Begin the Enterprise contractual SLA only after production measurement**
      and legal/commercial approval. Closed Beta carries no formal commercial
      SLA, and no AI generation completion-time SLA is offered.
- [ ] **Meet the Closed Beta launch gates** (ADR-0053 Decision 12), including the
      zero-tolerance items: double Unit consumption 0, duplicate Provider
      charging 0, cross-tenant exposure 0, Sev1 0, loss-making Jobs 0.

### Activation gates — BLOCKED pending explicit CTO authorization

- [ ] Paid Provider Activation
- [ ] Production Provider credentials
- [ ] Production AI paid calls
- [ ] Production scheduler activation (Cloud Scheduler)

Documentation approval is **not** activation authorization (ADR-0054 Decision 7).
