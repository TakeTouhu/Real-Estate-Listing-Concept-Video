# Implementation Roadmap

Version: 2.0
Status: Approved initial-release contract (pre-Commercial-Launch)

Authority: ADR-0052, ADR-0053, ADR-0054.

Phases 0 through 5C are **complete and merged**; their records are in
`docs/phase-*-completion.md` and must not be rewritten. The scope statements below
for completed phases are kept as the plan they were delivered against. **Paid
Provider Activation and production scheduler activation remain BLOCKED**
(ADR-0054 Decision 7).

## Phase 0 — Engineering foundation

Scope:

- repository and monorepo structure
- TypeScript strict configuration
- local development environment
- CI pipeline
- minimal authenticated health-check application
- testing foundation
- architecture decision records
- environment/secret conventions
- WaveSpeedAI provider ADR and adapter contract
- gap analysis and completion report

Completion criteria:

- local setup works from documented steps,
- CI runs typecheck, lint, unit tests, and build,
- authenticated health endpoint and minimal UI work,
- no secrets committed,
- provider interface compiles with a fake adapter,
- Phase 0 completion report lists exact results.

Do not call the real WaveSpeedAI API in Phase 0.

## Phase 1 — Identity, organizations, and tenant isolation

Scope:

- PostgreSQL and Prisma foundation
- users, organizations, memberships, roles, invitations
- authentication/session implementation
- organization-scoped repositories
- audit log foundation
- tenant-isolation tests

Completion criteria: cross-tenant access is denied by automated tests and all writes produce required audit events.

## Phase 2 — Properties and secure media upload

Scope:

- property CRUD
- signed direct uploads
- file-content validation
- malware-scan integration boundary
- EXIF sanitization and image normalization
- private object storage
- asset retention/deletion states

Completion criteria: an authorized creator can upload valid photos and cannot access another organization’s assets.

## Phase 3 — AI analysis and storyboard

Scope:

- room classification adapter
- quality, duplicate, privacy, and safety analysis
- editable room labels and image order
- storyboard generation
- prompt compilation and moderation

Completion criteria: users can review and correct all AI decisions before generation.

## Phase 4 — WaveSpeedAI scene generation

Scope:

- `WaveSpeedVideoProvider`
- configurable model capabilities
- asynchronous prediction submission
- provider status mapping
- verified webhook and bounded polling fallback
- temporary output download and managed-storage copy
- retry, timeout, cancellation, and dead-letter behavior
- provider contract tests behind explicit spending controls

Completion criteria: a scene can be generated end-to-end without exposing API keys, provider IDs, or temporary URLs.

## Phase 5 — Video composition and delivery

Delivered as 5A (composition plan), 5B (composition execution and the managed
final object) and 5C (deliverable validation and the publication boundary). All
three are merged; see their completion reports.

Scope as delivered:

- FFmpeg composition and composition profile v1
- output validation
- the durable deliverable verdict and Transaction G — job `DELIVERABLE_READY`,
  the deliverable pointer, and exactly-once Unit consumption

**Superseded from the original plan:** "human review, approval, rejection" is
removed from the product (ADR-0052 Decision 2), and the original completion
criterion "cannot be shared before approval" no longer applies — customer share
links are not in the initial release at all (ADR-0052 Decision 12).

**Still unimplemented from this phase's scope:** the AI-generated disclosure
renders at no layer, and the company logo pipeline does not exist. Both are
required for the initial release and are tracked in `docs/decisions/TODO.md`.

**DS-1 — the AI disclosure layer v1** (ADR-0071, no migration): the exact text,
Mode A's geometry and six committed transparent images, one per size
composition produces, white at 70% over a faint shadow and never under 12
pixels (the product owner, 2026-10-20). Nothing draws them into a video yet;
DS-2 to DS-6 build the Clean Master, the overlay and the publication gate.

**DS-2 — real FFmpeg in CI** (ADR-0072, no migration): a `media` CI job runs
the dormant composer and inspector on real FFmpeg in all six sizes, and lays
each disclosure image over a real encode on nine backgrounds, neutral and
coloured. The encode keeps the text's lightness within 17 levels of 255 at any
pixel, and under 1.7 on average. No application code changes.

**DS-3 — the disclosure mode, frozen at admission** (ADR-0073, migration 29):
each generation job records the mode it was admitted under and each deliverable
version the mode it was planned under, bound into the plan's input fingerprint
(now v2). Only Mode A can be stored; admission refuses any other mode. Nothing
admits a whole-video generation or draws the disclosure yet.

**DS-4 — the Clean Master record and its internal location** (ADR-0074,
migration 30): one receipt row per composed deliverable version for its
overlay-free master, at `org/{organizationId}/internal/clean-masters/{version}`.
No signed URL of either purpose is made or honoured for any key under
`internal/`. Nothing writes a master yet; DS-5's composition will.

**DS-5a — the Clean Master encode, and the disclosure laid over it**
(ADR-0075, no migration): the composer can encode the overlay-free master at
CRF 16 and make the customer's video from it at the profile's CRF 18 with the
disclosure image for its size laid over it, refusing an image that is not the
reviewed one and handing FFmpeg a private copy of the checked bytes. No input's
tags or chapters reach a composed file. Real FFmpeg in CI proves both in all six
sizes. Composition does not call either yet; DS-5b will.

**DS-5b-1 — storing the Clean Master, and checking it before the disclosure**
(ADR-0076, no migration): a store that keeps the master first-wins under the
internal namespace and copies back exactly the stored bytes with their receipt,
at most 1 GiB; and an inspector that reads a master's frame size and a frame
rate its base and average agree on, refusing a master that is not the
profile's or asks to be shown turned. Real FFmpeg in CI proves every composed
master matches its profile and masters of another size, rate or orientation do
not. Nothing calls either yet; DS-5b-2 runs them in
composition.

**DS-5b-2a — composition's records for the Clean Master** (ADR-0077,
migration 31): the composition claim carries the version's frozen disclosure
mode and its master's key; Transaction J2 records the master's receipt in the
same commit as the video's, and a replay that disagrees about either is a
defect; discovery stops offering work frozen under a profile the build does not
carry or planned under a disclosure mode it does not draw; and two block codes
exist for a master over its ceiling or not usable.
Composition still runs profile v1 and makes no master; DS-5b-2b switches it.

**DS-5b-2b-1 — composition makes the Clean Master first** (ADR-0078, no
migration): composition profile v2. The runner makes the overlay-free master
from the scenes and stores it first-wins, or reuses the one already stored,
checks the stored copy's size and frame rate, makes the customer's video from
it with the version's disclosure, and finalizes with both receipts. A master
over its ceiling or not usable blocks with its own code, and a stored video
found without its master is a defect. Nothing in production runs it.

**DS-5b-2b-2 — every video is made from a recorded master** (ADR-0079, no
migration): Transaction J2 refuses a finalize that names no Clean Master and
records the master on every commit; the composer's one-pass encode of the
scenes into a video is removed; and a media suite runs the runner end to end on
real FFmpeg, the real storage adapters and an in-memory object store, fresh,
from another attempt's master, after a failed store, after a lost lease and
with a master of another size.

**DS-6a — publication requires the disclosure and the master** (ADR-0080, no
migration): Transaction G publishes a version, first or replacement, only when
its composition's frozen profile drew the version's disclosure mode and its
Clean Master is recorded at its canonical key; otherwise it refuses with a
defect and writes nothing. Validation discovery and the claim no longer offer
or validate such a version, and the sweep reports any defect for that
deliverable and goes on to the rest.

**DS-6b — a deliverable must measure its planned size and length** (ADR-0081,
no migration): a video that is not its composition's frozen frame size, or not
its job's admitted length within one frame period, is recorded `INVALID_MEDIA`
with `VIDEO_DIMENSIONS_INVALID` or `DURATION_INVALID` and is not published.
`finalizeValid` and Transaction G refuse a `VALID` verdict off that plan as a
defect, and discovery no longer offers one. The disclosure plan's six
milestones are built, for Mode A; the terminal settlement of an unusable deliverable is
not (ADR-0052 Decision 19, `docs/decisions/TODO.md`).

**GS-1 — a failed deliverable settles its job** (ADR-0082, no migration): the
first milestone of the generation-to-preview plan the product owner approved on
2026-10-26. A composition `BLOCKED` and a terminal `INVALID_MEDIA` or
`INTEGRITY_MISMATCH` verdict settle their job in the same commit: an initial
generation becomes `FAILED_TERMINAL` and its reservation is released, and a
failed replacement returns the job to the video the customer already holds,
charging no Unit (a scene regeneration right it used stays counted, an open
decision). The three failure classes settle identically, and the
generic transition API can no longer end a job that holds a Unit. Provider-side
failures are GS-2's.

**GS-2a — a scene whose attempts ended without a video settles its job**
(ADR-0083, no migration): a bounded sweep, Transaction K, settles a scene request
whose attempts all ended, the newest without a video (a provider refusal, a
provider failure or an unresolved submission). An initial generation's request, scene and job fail
and its Unit is released; a failed scene regeneration returns to the video the
customer already holds, charging nothing and spending no regeneration right. How
the attempt ended never enters the decision. Dormant: nothing in production runs
the sweep. Ending the failed job's other scenes is GS-2b's.

**GS-2b — a failed job's other scenes close** (ADR-0084, no migration): a
bounded sweep, Transaction L, closes each open scene of a failed job once
nothing of it is at the provider. A scene that never started is cancelled with
its pending request; one that started, or whose request was admitted, fails, an
attempt still waiting to be sent is cancelled before submission and its request
fails. A scene with an attempt the
provider may hold waits until that attempt ends; a ready scene is left alone.
Nothing moves money: the job's Unit was released when it failed. Dormant:
nothing in production runs the sweep.

**GS-3 — a shared folder holds development and CI objects** (ADR-0085, no
migration): one folder on disk, named by `SHARED_STORAGE_DIR`, holds the
objects the web app and the worker share in development and CI, and keeps them
across restarts. The web app reads and writes it through the `ObjectStorage`
port and the worker through its S3-shaped seam, both unchanged, so the staging
sink, composition input and output and the Clean Master store run over it as
they are. Refused in production; production storage stays Google Cloud Storage
(Phase 7). The worker opens it with GS-9's pipeline command.

**GS-4a — a storyboard is saved in one commit** (ADR-0086, no migration), the
first of GS-4's three pull requests: a composition's scenes, its
`STORYBOARD_READY` status and its fingerprint are saved in one transaction that
first locks the project row, so a project's scenes always belong to the
fingerprint it carries, and two compositions of one project take turns. The
start step (GS-4b, GS-4c) is to rely on it to copy a storyboard that is current.

**GS-4b — a generation starts in one commit** (ADR-0087, migration 32): under
the project row held `FOR SHARE`, one transaction checks that the project still
holds the storyboard the service judged current, derives the quality from the
project's resolution, creates the job and reserves its Units through
Transaction B, copies the storyboard's scenes with their first requests, and
records the audit entry; or writes nothing. A start key, unique per project,
answers a replay, even one arriving at the same moment, with the job it
started. The job stays `RESERVED`. Nothing outside tests constructs it until
GS-4c's service and GS-10's route.

**GS-4c — the start service** (ADR-0088, no migration), the last of GS-4's
three pull requests: `video.generate` and `unit.consume`, reach, and a deleted
Property's project answered as not found; the replay read before the storyboard
is judged; freshness; the quality and scenes the customer confirmed; the
quality from the project's resolution, offered only where a verified route
serves it (Normal today); scenes composed for generation; the length; the Unit
period opened first; then the start commit, with Mode A, new ids, the server
clock and the audit entry. The commit also re-checks the Property under its
lock. Every refusal writes no job, reservation or `generation.started` entry;
one after the period step leaves only the period and its own entry. Nothing
outside tests constructs it until GS-10's route.

**GS-5a-1 — the route table and price catalog are passed in** (ADR-0089, no
migration): a `RoutePolicy` (version, qualities, routes) that the
paid-submission gate authorizes against, production's when none is passed,
and from which the start's quality offer is built (the start always takes an
offer; production's is Normal only). A policy outside production is built by
`defineRoutePolicy`, which refuses production's version and a quality with no
route. The paid-submission repository verifies snapshots against the catalog
it is given, production's when none is. The authorization record names the
policy's version. Production behaves exactly as before; GS-5a-2's factory,
which refuses production, will pass the test route's.

**GS-5a-2 — the test route is built only outside production** (ADR-0090, no
migration): `createFakeRouteKit` hands out the test provider's model catalog,
a route policy (Normal at 720p, HQ at 1080p, each generated natively, and no
production route), the start's quality offer from the same policy, a nominal
price added to a copy of production's catalog, and a fixed development
exchange rate. It refuses production, given or ambient, and any provider but
the fake one, with no override. Production's tables are unchanged, and nothing
outside tests builds the kit until GS-9's pipeline command.

**GS-5b — a billing cycle's revenue is read from its period** (ADR-0091, no
migration): the Cost Safety Guard's revenue is the monthly price of the plan
the cycle's entitlement period was opened on plus the period's uncancelled
Unit purchases, tax-exclusive, as the product owner decided on 2026-10-27;
Enterprise stays unknown, so its cycles keep pausing. The gate's session
reads the period, its purchases and their cancellations in one statement on
the gate's own transaction, while the cycle's cost-admission lock is held. Nothing outside tests
constructs the paid-submission service until GS-9.

**GS-6 — the test provider makes a real clip from the photo** (ADR-0092, no
migration): `createFakeClipStudio` reads the scene's photo through its signed
URL, makes a clip that slowly zooms into the whole photo and pans across it,
at the request's aspect ratio and native size (720p or 1080p) and length, and
keeps it; the fake provider accepts a request only once its clip is made and
refuses it otherwise. The studio's status source answers for the clips it
keeps, and its byte source streams them to the transfer core. The FFmpeg clip
maker is in `@app/storage`. Both refuse production, and nothing outside tests
builds them until GS-9.

**GS-7a — the concurrent-job limit and a waiting job's launch plan** (ADR-0094,
no migration): each plan records how many jobs may run at once (Standard 1,
Premium 3, Enterprise 5), and a job holds a place from launch until it is
delivered or fails. `JobLaunchPlanner` plans a waiting job whole: one route for
every scene, chosen from the route policy and the model catalog and never
guessed between two, each scene's prompt rendered and priced at one instant
against the one contract in force. Nothing outside tests builds it until the
launch commit (GS-7b) and the pipeline command (GS-9).

**GS-7b — the launch commit** (ADR-0095, no migration): a waiting job starts
under its organization's limit, read from the current subscription, oldest
first and past a deleted Property's job. Under one launch lock per organization
its rows are locked and found as the start wrote them and as the plan was made
from, and the job and every scene start and each scene's first attempt is
admitted in one commit, or nothing is written. The same video started twice
waits for the first. Nothing outside tests runs it until the pipeline command
(GS-9), and the attempts it admits are not sent until GS-7c.

**GS-7c-1 — the boundary an orchestrated attempt crosses** (ADR-0096, no
migration): the legacy executor's discovery, claim and park act only on legacy
rows, so it never claims an orchestrated attempt, which reads `QUEUED` in the
legacy column for life. The paid-submission gate, once its pure rules permit,
locks the attempt's photo and its Property and moves the attempt only while
the Property stands and the photo is still the source preparation signed,
neither deleted nor changed (`SOURCE_INVALID` otherwise), and writes the paid call's `generation.submission_started` audit
entry in the commit that moves it to `SUBMITTING`. Nothing outside tests
constructs either, and nothing sends an attempt until GS-7c-2.

**GS-7c-2a — finding an attempt to send, and ending one refused for good**
(ADR-0097, no migration): discovery offers the orchestrated attempts waiting
to be sent, oldest first, with the organization each belongs to, passing over
any whose job has failed or whose Property is deleted. When preparation
refuses one for a reason that can never pass, such as its photo deleted, the
attempt ends before submission with that reason, in one commit behind the
cost-admission lock, and the attempt failure settlement then releases the
job's Unit. A reason that may pass leaves it waiting for the next pass.
Nothing outside tests constructs either, and nothing sends an attempt until
GS-7c-2b.

**GS-7c-2b — sending an attempt once, and recording the answer** (ADR-0098, no
migration): the sender takes each attempt discovery offers through
preparation, a check that the photo's signed URL has at least 300 seconds
left, the paid-submission gate, one POST through the provider port and the
record of the provider's answer. A send whose answer is lost is recorded as
unknown, never sent again, and a pass that cannot record an answer sends
nothing more. Once one attempt of a job has ended in a pass, the
job's other attempts are not sent in it, since the job will fail and its Unit
is released. Each pass starts after the last attempt the previous one was
offered, so attempts left waiting do not hold back newer ones in any
organization. Nothing outside tests constructs the sender; the pipeline
command (GS-9) is what will, on the test provider only.

**GS-7d-1 — ending a waiting job that can never launch** (ADR-0099, no
migration): a waiting job whose own rows make it impossible fails and its
Units come back, in one commit behind the cost-admission lock: its Property
was deleted (the product owner's decision of 2026-10-29: at once, not after
the 30-day trash period), a fact frozen at the start that the planner refuses
before any catalog, or rows not as the start wrote them. The cause is decided
from the rows the ending locks; a hold that is not `RESERVED`, or a job with an
attempt, is never released. A job refused for a route, a price or a rate keeps
waiting. The launch runner ends a deleted Property's waiting jobs first, then
hands the ending any candidate that can never launch, so such a job, once
its organization has a place to offer it, no longer holds back its queue.
Transaction L then cancels the job's scenes. Nothing outside tests constructs the runner or the repository.

**GS-7d-2 — ending a generating job's attempt whose Property was deleted**
(ADR-0100, no migration): such an attempt, which discovery never offers and
the gate refuses for good, ends before submission with `PROPERTY_DELETED`, in
one commit behind the cost-admission lock with the Property held while it
decides; the attempt failure settlement then fails the job and releases its
Unit, and Transaction L closes its other scenes. The sender ends up to its
limit of them, one per job, before its window, and one the gate refuses as
deleted since discovery at once. An attempt whose photo is gone was already
ended by preparation (GS-7c-2a). Nothing outside tests constructs the sender or
the repository.

**GS-7d-3a — ending a deleted Property's launched job before its video is
assembled** (ADR-0102, no migration): a launched job in `GENERATING`,
`SCENES_READY` or `COMPOSITION_PENDING` whose Property was deleted, with no
delivered video and its Unit `RESERVED`, fails and its Unit comes back in one
commit behind the cost-admission lock, the Property held while it decides.
Transaction L then closes its open scenes; one already at the provider still
finishes there and is never delivered. The launch runner ends them after the
waiting ones and before its launches, so the place each frees is taken in the
same pass. A job being assembled or checked is GS-7d-3b's. Nothing outside
tests constructs the runner or the repository.

**GS-7d-3b — Transaction G refuses a deleted Property's first video**
(ADR-0103, no migration): Transaction G takes the cost-admission lock first and
holds the job's Property `FOR SHARE` after the reservation. Finding it deleted
when it would publish a job's first video, it publishes nothing: the job fails
and its Unit is released in that commit, through the settlement of a cycle with
no usable video, so the cause cannot change the bill. A replacement, a replay
and a stale target are answered as before. Nothing outside tests constructs the
validation repository or its runner.

**GS-8 — planning a video's composition once its scenes are ready** (ADR-0104,
no migration): a dormant runner finds the `SCENES_READY` jobs Transaction I
would plan, oldest first, and calls it once per job with a fresh version id.
The query mirrors every refusal of Transaction I, so a job it would refuse
never holds the head of the batch; a verdict bound to other bytes is offered
and reported as that job's failure on every pass, keeping its place until
someone repairs it. Transaction I is unchanged. Nothing outside
tests constructs the runner.

**GS-9a — the launch window moves** (ADR-0105, no migration): the launch
candidate query reads after a `{ createdAt, generationJobId }` cursor, and each
launch pass returns `next`, the last organization read when its window was
full. A caller that carries it reaches every organization in turn, so
organizations whose oldest job waits for a route, a price or a rate no longer
keep every other organization's jobs from being offered. The instant is
compared in UTC whatever the session's time zone. GS-9 is split into four
milestones: this, the development assembly (GS-9b), the pipeline command
(GS-9c) and its end-to-end test (GS-9d).

**GS-9b-1 — the development pipeline's assembly** (ADR-0106, no migration): in
the worker, one function builds the launch, the submission, the provider
output, the maintenance at the provider boundary and Transactions K and L on
the test provider and the shared folder, and runs none of them. It is refused
in production and unless `VIDEO_PROVIDER=fake`, before anything is opened.
Photos are signed under an `https` address that never resolves, and the test
provider reads each one as the download route serves it. A database suite runs
a started job through the launch, the send and the copy of each clip, and
through the release of its Unit when a clip cannot be made. GS-9b-2 builds the
steps after the copy.

**GS-9b-2 — the steps after the copy** (ADR-0107, no migration): the assembly
also builds media validation and its failure resolution, scene delivery (F),
the composition plan (I), the composition (J) and the final validation that
publishes (G), on the machine's FFmpeg and ffprobe over the shared folder, and
still runs none of them. The database suite now makes a real video through
every step: a started job ends `DELIVERABLE_READY` with its Unit consumed, and
a job whose clips are unusable is retried once and then releases its Unit. The
database CI job installs FFmpeg for it. GS-9c is the command that runs them.

**GS-9c — the development pipeline command** (ADR-0108, no migration):
`pnpm --filter @app/worker pipeline --provider-folder <absolute path>` runs
every step once per cycle, in the order work flows, carrying the launch and
submission windows' cursors, until cycles that change nothing have read both
windows through. It stops at once when a step throws, after the cycle when an
answer from the provider was not recorded, and at `--max-cycles`; it never
waits, and work handed back for later waits for the next run. Every outcome a
step can report is counted as a change, a failure or neither, and a failure
makes the run exit 1. It prints counts only. It is refused in production,
unless `VIDEO_PROVIDER=fake`, on a database not on this machine, and on one
holding any attempt of another provider. The database suite runs its loop: a
started job becomes a published video and the run ends quiet. That is the
end-to-end test GS-9d planned, so GS-9 ends here. Only a test can start a
video until GS-10 gives the customer a way to; the command then takes it to
publication.

**GS-10a — what the start screen offers** (ADR-0109, no migration): the start
service gains `offer`, a read that writes nothing and answers, in the start's
own order, what a start of the project's storyboard would be now: its quality,
scenes, length and Units, with a forecast of how many would come from Base
Units and how many from add-on Units; or why not (not composed, stale,
compose again, quality not offered, too long, no plan, Units short). A Unit
period nobody has opened is read as opening it would hold it. GS-10 is split
into four milestones: this, the product owner's rule on starting again
(GS-10b), the start route in development only (GS-10c) and the start page
(GS-10d). Nothing outside tests constructs the service yet.

**GS-10b — one video of a project at a time** (ADR-0110, no migration): a
project is started again only once its video ended without one and its Units
came back. The start commit, under a new per-project advisory lock taken
first, finds the job that holds the project and answers `VIDEO_EXISTS` with it,
writing nothing; the start service and the offer answer the same before
anything else about the storyboard. It applies the recommended answer to the
question put to the product owner on 2026-10-30, which is still open.

**GS-10c — the start route, in development only** (ADR-0111, no migration):
`POST /api/video-projects/{projectId}/generations`, a form post from the start
page, starts a project's video through the start service as the signed-in
member and sends the customer to the project page, or back to the start page
saying why nothing was started. The web app builds the start only where the
test provider's route kit is handed out (not production, `VIDEO_PROVIDER=fake`),
with the kit's qualities; anywhere else the route answers `404`. Where it is
built, it checks the post's `Origin` before the session, as the purchase route
does. A started job waits for the development pipeline command.

**GS-10d — the start page, in development only** (ADR-0112, no migration):
`/properties/{propertyId}/video-projects/{projectId}/start` shows the start's
offer as the signed-in member: the quality, the scenes in order, the length,
the Units it would reserve and where they would come from, or why the video
cannot be started now. A ready offer has one form, every field hidden, with a
key made each time the page is shown, which posts to the start route. The
project page links to it for a member holding `video.generate` and
`unit.consume`, and says the start was confirmed on the way back. Where the
start is not built the page is not found and the link is not shown.

**GS-11a — a project's video, as its customer sees it** (ADR-0113, no
migration): a read of the project's newest video for any member who can read
its storyboard (`video.view` and the Property in reach): its phase in UXFlow's
words (queued, generating scenes, composing, validating, completed, failed,
cancelled; a delivered video stays completed while a new version of it is
made), whether its Units are reserved, used or back, how many of
its scenes are made, and its own id as the reference the customer quotes to
support. It names no provider, model or failure class, and reads the job, its
Units and its scenes in one snapshot. GS-11 is split in two: this, and the
project page that shows it with ADR-0052's message for a video that ended
without one (GS-11b). Nothing outside tests constructs the read yet.

**GS-11b — a project's video on its project page** (ADR-0114, no migration):
the project page shows its newest video in a "Video" panel, wherever the page
is: its phase, quality and length, how many scenes are made while it is made,
what became of its Units, and its support reference. A video that ended
without one shows ADR-0052's message as written, in Japanese, and whether a
new video can be started for the project (once its Units came back, ADR-0110).
A video not delivered whose Units were used is not described: it reads as
unreadable, with its reference, and is logged as an error. Nothing on the panel
retries the video, and the page shows the progress as of when it was loaded.
Row GS-11 is complete.

**GS-12a — serving a stored video, a range at a time** (ADR-0115, no
migration): storage reads an object, or one byte range of it, as a stream, and
the shared folder reads it from the file it opened, a bounded chunk at a time
and only as it is sent. The signed download route streams what it serves,
answers one byte range with `206` (or `416` for a range the object holds none
of), and serves a customer's video as `video/mp4`, so a player can start before
the whole video arrives and seek. No signed URL names a scene video: they stay
where they are and are refused by their own segment. GS-12 is split in three:
this, the preview on the project page (GS-12b) and the download (GS-12c).
Nothing a customer reaches signs a video yet.

**GS-12b-1 — a link to watch a project's delivered video** (ADR-0116, no
migration): the progress record names the job's delivered version, and a
reader of a project's progress is given a signed link to that version's video,
for 300 seconds, while its progress shows it completed, including while a new
version is made and when its Property was deleted. Each link is audited when
it is given. The signed route still checks the token alone. GS-12b is split in
two: this, and the player on the project page (GS-12b-2). Nothing outside
tests constructs the link yet.

**GS-12b-2 — the delivered video on the project page** (ADR-0117, no
migration): the project page's "Video" panel plays a delivered video with the
browser's own controls, from a link it asks for only when the progress shows
the video completed. Nothing plays until the member presses play, and the
controls offer no download where the browser honours that. A link's age is
measured from when it reached the page, never against the server's clock, and
counts time the device slept. When the video fails after its link ran out, each
link is renewed at most once and the video goes back to where it was; a new
link the page gives for another reason never restarts a video being watched.
Each page load that shows a delivered video audits one link, and so does each
renewal. GS-12b is complete; the download (GS-12c) follows.

**GS-12c-1 — a download link that names the file it saves** (ADR-0118, no
migration): a signed download link may carry the name its object is saved
under, signed with it, for a download only and only a name safe to send in a
header; the route then serves it as an attachment under that name, in both
RFC 6266 forms. Every other link is served as before. GS-12c is split in three:
this, the link to a project's delivered video for a member holding
`video.download`, audited (GS-12c-2), and the download on the project page
(GS-12c-3). Nothing signs a named link yet.

**GS-12c-2 — a link to download a project's delivered video** (ADR-0119, no
migration): a member holding `video.download`, with the Property in reach, is
given a 300-second link that saves the video a link to watch it names, as the
project's name with `.mp4`. Watching and downloading are separate permissions:
`video.view` alone gives no download link, and `video.download` alone does not
let a member watch. Each link is audited as `video.download_link_issued` on the
version. Nothing outside tests asks for one yet; the download on the project
page follows (GS-12c-3).

**GS-12c-3 — the download on the project page** (ADR-0120, no migration): the
"Video" panel shows a "Download video" button under the player, for a
delivered video and a member holding `video.download`. Showing it signs and
audits nothing; pressing it posts to `POST /api/video-projects/{id}/download`,
which asks for the audited link and sends the browser to it, so the file is
saved under the project's name and the page stays put. A download that gives
no link comes back to the page with one of three fixed notices; the page never
shows text the URL carries. GS-12 is complete; the browser test (GS-13)
follows.

**GS-13a — the browser test** (ADR-0121, no migration): `pnpm test:e2e` runs
Playwright's Chromium against the web app under `next dev`, with the test
provider, a shared folder and a disposable local database, and CI runs it in
an `e2e` job. The first test signs a new owner up, sets up MFA with its own
authenticator, has the operator command give the organization a plan and
uploads a Property's photos. GS-13 is split in four: this; starting a photo's
analysis from a page, which none offers yet (GS-13b); the rest of the way to a
downloaded video (GS-13c); and a video that is not made, with the plan's
completion report (GS-13d).

**GS-13b — analyze photos from the review page** (ADR-0122, no migration): the
review page offers "Analyze N photos not analyzed yet" to a member holding
`asset.upload` when a ready photo has no analysis, as the product owner chose
on 2026-11-08. One press asks the existing analysis route for each photo in
turn, then reads the page again; no route or rule is added. The browser test
now analyzes its three photos from the page.

**GS-13c-1 — the start refuses scenes no route can make** (ADR-0123, no
migration): before anything is reserved, the start asks the launch planner's
own route qualification whether one route can make the storyboard, as the
product owner chose on 2026-11-08. When the one route at the project's quality
refuses only scene lengths, the start page shows no form, names the lengths a
scene may be ("5 to 15 seconds") and the scenes that are not, and says what
changes them (a new project of a length that suits the photos, or more photos
for scenes too long); anything else no route can make reads as settings not
supported. A storyboard the launch could never route no longer holds a Unit.

**GS-13c-2 — the browser test makes and downloads a video** (ADR-0124, no
migration): a second browser test takes a new owner from analyzed photos to a
downloaded video through the pages: each photo approved, a 15-second 720p
project, three 5-second scenes, the start reserving one Normal Unit, the
development pipeline run once by the test, the video shown completed with the
Unit used, the player's link answering a byte range, and the download saved
under the project's name and decoded by FFmpeg as H.264 at 1280×720. The Units
page ends at 39 of 40.

**GS-13d — the browser test of a video that is not made** (ADR-0125, no
migration): a third browser test starts a video as the second does, then runs
the development pipeline's own steps in the test with a test provider that
makes no clip. The project page shows the video failed in ADR-0052's words,
its Unit back and not used, and no video to play or download; the start page
offers the same video again; the Units page goes from 39 back to 40 of 40.
GS-13 is complete, and with it the generation-to-preview plan
(`docs/generation-e2e-completion.md`, *The plan*).

Completion criteria as met: a composed deliverable is proved technically valid,
and publication and Unit consumption are one atomic, replay-safe commit.

## Phase 6 — Billing and commercial controls

Scope:

- the approved plans, Units, packages and storage quotas (ADR-0053)
- Unit ledger, including **quality-tagged** added-package blocks and the
  **eligibility-first** consumption order — eligible Base Unit → oldest eligible
  add-on → newest eligible add-on, FIFO within the eligible quality class, with
  the included HQ ceiling enforced inside the Base pool (ADR-0053 Decisions 2
  and 3)
- estimate, reservation, settlement and release
- **no automatic overage**; customer-approved Unit purchase
- Stripe checkout/webhooks for web self-service; invoice/bank transfer for
  sales-assisted contracts, representable **without** a Stripe object
- disclosure-mode change accounting (3 free per video, then 1 Unit per block of 3)
- the internal service-recovery budget
- the **Cost Safety Guard** decision point before any paid submission (ADR-0054
  Decision 3)
- billing reconciliation and admin controls

Completion criteria: generation and billing remain idempotent under retries,
duplicate webhooks and worker crashes; no route is knowingly submitted at a loss.

**Phase 6A — Unit entitlement / ledger foundation** (ADR-0055, migration 17):
entitlement periods with a frozen plan snapshot, quality-tagged add-on blocks,
multi-source eligibility-first allocation frozen at reservation, all-or-nothing
funding, and Transaction G spending the frozen set. Implemented and dormant; the
stale 12-month / 5% constants are removed.

**Phase 6B — the organization subscription and period renewal** (ADR-0056,
migration 18): one subscription per organization (plan, `SELF_SERVICE` or
`SALES_ASSISTED` channel, renewal anchor, commercial reference; Enterprise
sales-assisted only), monthly periods derived from the anchor, and renewal that
opens the period containing an instant on demand and idempotently — no
scheduler. Implemented and dormant.

**Phase 6C — the role templates and the role-assignment ceiling** (ADR-0057,
migration 19): the six ADR-0052 templates and the 27-permission matrix replace
`OWNER`/`ADMIN`/`CREATOR`/`REVIEWER`; every membership path asks the
role-assignment ceiling of every role it touches and audits each refusal;
`REVIEWER` became `VIEWER`; every existing check moved to its specific
permission, reads included. Built first because every commercial mutation
requires `billing.manage`, which did not exist.

**Phase 6D — individual permission grants** (ADR-0058, migration 20): a
member's effective permissions are its template plus its individual grants, with
`property.create` never effective for `VIEWER` or `BILLING`; grants and
revocations go through the grant ceiling (`permission.manage`, the target's role,
`OWNER`-only `permission.manage` / `billing.manage` / `disclosure.none`, delegate
only what you hold), each refusal audited. Dormant: no route or page grants.

**Phase 6E — membership changes made atomic and race-free** (ADR-0059, no
migration): invitation, acceptance, role change and removal each commit with
their audit entry in one transaction; a role change or removal applies only to
the role its ceiling saw; demoting or removing an `OWNER` counts the `OWNER`s
under a lock, so the last one can never be taken away; an invitation is accepted
once. Built before groups, which reuse the pattern.

**Phase 6F — groups and group membership** (ADR-0060, migration 21): an
organization's groups (unique, trimmed names) and their members, with both of a
member row's foreign keys carrying the organization; `group.manage` to change,
`group.view` to list; deletion `OWNER`/`ADMIN`-only even where another role holds
`group.manage`; adding or removing a member under the role-assignment ceiling;
each change committed with its audit entry, each refusal audited. Dormant: a
group confers no permission and no row access yet.

**Phase 6G — group permissions** (ADR-0061, migration 22): a group carries
permissions every member then holds, additively; a CHECK makes `disclosure.none`
impossible on a group, and `property.create` stays ineffective for `VIEWER` and
`BILLING`. Every group change that gives or takes a permission (a grant or
revocation on the group, adding or removing a member of a group that carries
any, deleting such a group) is checked as a direct grant or revocation to each
member it reaches, on the group as locked when the change commits. Changing a
group's permissions needs `permission.manage`. Dormant: no route or page gives a
group a permission.

**Phase 6H — Property assignment** (ADR-0062, migration 23): a Property's
responsible user (for `OWN`) and its group (for `GROUP`), each kept inside the
organization by a foreign key that refuses deletion. Creation sets them by the
creator's role (an `OWNER` or `ADMIN` chooses; a `MANAGER` is its own
responsible user in one of its own groups; a `CREATOR` is its own responsible
user, ungrouped); only an `OWNER` or `ADMIN` changes them later. A group's
deletion ungroups its Properties and a member's removal unassigns theirs, each
counted in its audit entry. Creation and every assignment change commit with
their audit entries. Dormant: no route or page assigns, and reach is not
enforced.

**Near-duplicate rule removal** (ADR-0063, migration 24, before 6I): look-alike
photos are the customer's responsibility (ADR-0052 Decision 14). Each photo is
approved on its own, with no cluster or primary choice; the one-approved-per-group
index is dropped; storyboards admit approved look-alikes; and no response or
screen carries look-alike data. The perceptual hash and duplicate group stay,
internally.

**Phase 6I-1 — Property reach on Properties and photos** (ADR-0064, no
migration): a member reaches the Properties its role's scope selects (every
Property for `OWNER`, `ADMIN` and `BILLING`; its groups' for a `MANAGER`; those it
is responsible for as a `CREATOR` or `VIEWER`). The Property list is filtered in
the query, and every Property and photo path answers a Property out of reach
exactly as one that does not exist.

**Phase 6I-2 — Property reach on analyses, video projects and storyboards**
(ADR-0064, no migration): analyses and their review, video projects,
storyboards and generation admission are reached exactly when their Property
is, and out of reach they are answered as rows that do not exist. A deleted
Property takes no new video project and lists none.

**MFA-1 — authenticator-app MFA, foundation** (ADR-0065, migration 25):
TOTP and recovery codes, the sealed secret, who must use MFA, and `MfaService`,
each change audited. Dormant: no route calls it yet.

**MFA-2 — the security page and two-step sign-in** (ADR-0065, no migration):
anyone may turn on authenticator-app MFA at `/security`, keep recovery codes,
move to a new device and turn it off when their role allows. Once it is on,
signing in asks for a code after the password.

**MFA-3 — mandatory MFA** (ADR-0065 Decisions 15 to 17, no migration): an
`OWNER`, `ADMIN`, `BILLING` or other holder of `permission.manage` or
`billing.manage` who has not set up MFA sets it up at their next request,
before reaching anything else. There is no grace period. The readiness probe
reports a missing `MFA_SECRET_KEY`.

**MFA-4 — an organization's requirement for all members** (ADR-0065 Decisions
18 and 19, migration 26): an `OWNER` or `ADMIN` may require MFA of every member
from the dashboard. Members without MFA set it up at their next request. Off
for every organization until turned on.

**UP-1 — plan provisioning and the Units page** (ADR-0066, no migration): the
first of four Unit purchase pull requests. An operator command gives an
organization the sales-assisted plan its contract names, naming the operator and
the reason in the audit entry. Every member with `unit.view` can see the plan,
the period and the Units left on a new Units page; `billing.view` adds how the
plan is paid. The page writes nothing.

**UP-2 — the Unit purchase record** (ADR-0067, migration 27): the approved
package prices in the catalog, and a purchase approved by a `billing.manage`
holder written with its block and both audit entries in one transaction,
bought once per idempotency key, re-checked under the period's lock.

**UP-3 — the Unit purchase screen** (ADR-0068, no migration): a holder of
`billing.manage` in an invoice-paid Standard or Premium organization can buy one
additional Unit package at a time from the Units page. The confirmation step
states the Units and their quality lock, the price excluding tax, the date they
expire with no carry-over or refund, and that the purchase is invoiced; one
button approves it and the Units are usable at once. Enterprise packages are
listed as bought through sales. The purchase route refuses a post from another
origin.

**UP-4 — this period's purchases and the invoicing export** (ADR-0069, no
migration): a holder of `billing.view` sees each package bought this period on
the Units page, with its price excluding tax, when it was approved and by whom.
An operator command writes the invoice-paid purchases approved in a window to a
new CSV file, per organization and contract, for invoicing; each organization
listed is audited.

**UP-5 — cancelling a mistaken purchase** (ADR-0070, migration 28): an operator
command cancels a purchase made by mistake, after showing it and only with
`--confirm`. Only VTaVision's own mistake is free: its unused Units are
withdrawn at once, Units already used stay used, and the purchase is not
invoiced. The customer's mistake is charged, unless it is cancelled within 10
hours of its approval with none of its Units used. The export marks a
cancelled purchase with nothing to invoice, and the Units page says so.

**Accounts and team** — the plan the product owner approved on 2026-11-09
(`/mnt/project-files/cto/accounts-team-proposal.md`; gap analysis in
`docs/accounts-team-gap-analysis.md`): sending email, email verification and
password reset (ADR-0052 Decision 18), then screens for the members,
invitations, groups, Property assignment and permissions built in Phases 6C to
6I, with the seat limit, and a browser test (AT-1 to AT-12).

**AT-1 — the product sends email through a port** (ADR-0126, no migration):
one `EmailSender` port and one checked message (three kinds, one plain ASCII
recipient, a one-line subject, a plain-text body), and a development outbox
that writes each email as a private file in an absolute folder
(`EMAIL_OUTBOX_DIR`), refused in production. Nothing sends yet; no production
email service is chosen.

**AT-2 — an organization is created in one transaction** (ADR-0127, no
migration): the organization, its founding `OWNER` and `organization.created`
are written together or not at all, and a slug taken meanwhile by another
organization is looked for again, up to three attempts.

**AT-3a — email verification links** (ADR-0128, migration 33): where a
verified address is recorded (`users.emailVerifiedAt`), one-time links kept as
their token's SHA-256 (`account_links`), and the service that mails a 24-hour
link and verifies the address when it is opened, once. Dormant: sign-up, the
verify page and the guard arrive in AT-3b.

**AT-3b — email verification is required** (ADR-0129, no migration): sign-up
refuses an address no email can reach and mails a link to the development
outbox, on `APP_BASE_URL`; a sign-in whose address is not verified sees only
the verify page, after its MFA code and before MFA set-up, and can have the
link sent again; the link verifies with one press, with no sign-in. The browser
tests open the link from the outbox. Production has no email service yet.

**AT-4a — an account is registered in one transaction** (ADR-0130, no
migration): the user, its password and `user.registered` are written together
or not at all, and of several sign-ups for one email at once, one is made and
the others are told the email is taken. Password reset follows in AT-4b and
AT-4c.

**AT-4b-1 — password reset links, and a sign-in with a replaced password**
(ADR-0131, no migration): a reset link, valid for 1 hour, can be asked for and
is kept and mailed for an active account; any other address writes and sends
nothing, and the answer is the same. A sign-in makes its session only while
the password it checked is still the account's, so a reset will leave no
session behind. Nothing asks for a link until AT-4c; AT-4b-2 uses it.

**AT-4b-2 — resetting a password with a link** (ADR-0132, no migration):
within its hour a link replaces the password once, ends every session of the
account and deletes its other unused reset links, with `user.password_reset`,
in one transaction. A password under 10 characters is refused and leaves the
link usable. MFA and the address's verification stay as they are. A sign-in
and a reset on one account wait for each other in either order, and no session
made with the old password survives. Nothing reaches it until AT-4c.

**AT-4c — the password reset pages** (ADR-0133, no migration): the sign-in
page links to `/reset-password`, which asks for the account's email address
and answers the same whatever the address and whatever failed. The emailed
link shows the new-password form only while it would reset a password, and
every link that resets nothing gets the same answer. After a reset the account
is signed out everywhere, and the next sign-in still asks for the MFA code and
for an unverified address to be verified. A browser test runs the whole reset.

**AT-5 — the members page** (ADR-0134, no migration): a holder of
`member.view` sees, from the dashboard's "Members" link, the organization's
seats taken out of its plan's included users, its members with their roles,
and its pending invitations that have not expired. Every member takes a seat,
and so does such an invitation; an organization with no plan has no seats yet.
The page writes nothing. No page or route invites or changes a member yet.

**AT-6a — invitations within the seats** (ADR-0135, migration 34): inviting
needs a plan and a free seat, counted in one statement in the transaction
that writes the invitation under a lock on the organization, so two
invitations cannot take one seat. One pending invitation per address, held by a unique index; an
expired invitation is marked `EXPIRED` when its address is invited again, and
a member's address is refused. The invitation is mailed after it is kept.
Cancelling a pending invitation is under the role ceiling, audited, and frees
its seat. No page or route invites or cancels yet (AT-6b).

**AT-6b — inviting and cancelling from the members page** (ADR-0136, no
migration): a member holding `member.manage` invites from the members page
with the roles its ceiling allows, and cancels pending invitations of those
roles. With no plan, or every seat taken, the page says why there is no form.
Two same-origin form posts answer with the members page and a fixed code; the
address and the token never reach the page's address. The link opens
`/accept-invitation`, which AT-7 builds; until then the email goes only to the
development outbox.

**AT-7a — accepting an invitation** (ADR-0137, no migration): only the
account with the invited address, once that address is verified, accepts,
with the invited role; another account, or an unverified one, is refused and
nothing is written. The inviter's ceiling and the plan are asked again, and
the acceptance needs a seat counting members only, counted in the transaction
that writes the membership under the organization's lock, so two acceptances
cannot take the last seat. No page or route accepts yet (AT-7b).

**AT-7b — opening and accepting an invitation** (ADR-0138, no migration): the
emailed link opens `/accept-invitation`, which shows the organization and the
role offered, never the invited address, and asks for one press. A browser
that is not signed in keeps the invitation waiting in an `HttpOnly` cookie
for a day while its person signs in or creates an account, verifies it and
finishes MFA; the organizations page then brings it back to be accepted. A
refusal is answered with a fixed sentence. A browser test follows an owner's
invitation through a new colleague's sign-up and verification to the
membership.

**AT-8a — changing a member's role** (ADR-0139, no migration): the members
page gives an `OWNER` or `ADMIN` a role form on each other member whose role
it may give, offering the other roles within its ceiling. A same-origin form
post carries the role the page showed and calls the membership service,
which asks the ceiling of both roles, changes only a member still holding
the role shown, keeps the last `OWNER` and audits the change; a change to
the role held writes nothing. The browser test of joining by invitation
ends with the owner making the new colleague a Viewer.

**AT-8b — removing a member** (ADR-0140, no migration): the members page
gives an `OWNER` or `ADMIN` a closed removal form on each other member whose
role it may give, which says what removing does before its button. A
same-origin form post carries the role the page showed and calls the
membership service, which asks the ceiling of the member's role, removes
only a member still holding the role shown, keeps the last `OWNER`, leaves
the member's Properties with no responsible user and audits the removal; the
member's account stays. The browser test of joining by invitation ends with
the owner removing the colleague.

**AT-9a — the groups page** (ADR-0141, no migration): a holder of
`group.view` sees the organization's groups by name, each with its members,
on a page the dashboard links; a holder of `group.manage` creates a group
with a same-origin form post, answered with the page and a fixed code. A
refused name now says why (`INVALID_NAME`, `NAME_TAKEN`). Renaming and
deleting a group (AT-9b) and changing its members (AT-9c) follow. A browser
test creates a group.

**AT-9b — renaming and deleting a group** (ADR-0142, no migration): a holder
of `group.manage` renames a group from a closed form that carries the name
the page showed, so a group renamed meanwhile is not renamed again unseen
(`STALE`, now a `details.reason`). An `OWNER` or `ADMIN` holding it deletes a
group from a closed form that says what deleting does; its members stay and
its Properties are left with no group. Both are same-origin form posts
answered with the page and a fixed code. The browser test renames and
deletes the group it created.

**AT-9c — adding and removing a group's members** (ADR-0143, no migration):
an `OWNER` or `ADMIN` adds a member of the organization to a group, and
removes one, from closed forms on the groups page, within the
role-assignment ceiling: an `ADMIN` only `MANAGER`, `CREATOR` and `VIEWER`
members. The page offers only the members the viewer may add or remove, and
the remove form says what leaving the group does. A missing group or member
now says which (`details.reason`). Both are same-origin form posts answered
with the page and a fixed code. The browser test adds the owner to its
group and removes them. AT-9 is complete.

**AT-10a — changing a Property's assignment on its page** (ADR-0144, no
migration): an `OWNER` or `ADMIN` sees a Property's responsible user and
group on the Property page and changes either from a closed form, which
carries the assignment shown, so a change someone made meanwhile is never
undone. Anyone else sees neither. An invalid choice now says which
(`details.reason`). It is a same-origin form post answered with the page and
a fixed code. A browser test assigns a Property to a group and its owner and
then deletes the group. Choosing the assignment when creating a Property
follows in AT-10b.

**AT-10b — choosing a Property's assignment when creating it** (ADR-0145, no
migration): the home page's "Add a property" form offers what the member's
role may choose. An `OWNER` or `ADMIN` chooses the responsible user and group,
each "None" unless chosen. A `MANAGER` is responsible and chooses one of its
own groups, so a `MANAGER` in several groups can now create a Property; one
in no group is told why it cannot. A `CREATOR` is responsible, in no group.
Anyone without `property.create` sees no form. The create route is now a
same-origin form post, and refuses ids over 64 characters unread. The home
page no longer fails for a `BILLING` member, who sees no Property list. A
browser test creates a Property with its owner responsible and in a group.

**AT-11a — a member's permissions page** (ADR-0146, no migration): AT-11 is
split into this page, individual grants on it (AT-11b) and a group's
permissions on the groups page (AT-11c). Each member on the members page
links to a page listing every permission a member can hold, whether it is in
effect, and whether their role, an individual grant or their groups give it,
the groups named only for a viewer holding `group.view`. A holder of
`member.view` sees it; viewing writes nothing. Permissions nothing in the
product uses yet say so. A browser test opens an owner's own permissions.

**AT-11b — giving and taking back individual permissions** (ADR-0147, no
migration): a member's permissions page offers a holder of
`permission.manage` to give each permission the member cannot use now, and
to take back each one given individually, as `PermissionGrantService` and
its ceiling allow; refusals stay audited. Two same-origin form posts answer
with the page and a fixed code. `disclosure.none` is not offered before
Mode C. The browser test of joining by invitation gives the new colleague a
permission and takes it back.

**AT-11c — a group's permissions** (ADR-0148, no migration): the groups page
shows what each group gives its members, and offers a holder of
`permission.manage` to give a group a permission and take one back, as
`GroupService` and its ceiling allow for the viewer and every member;
refusals stay audited. Delete, and whom the page offers to add or remove,
are now decided per group, under the ceiling of what the group gives. Two
same-origin form posts answer with the groups page and a fixed code. The
browser test of groups gives a group a permission and takes it back. AT-11
is complete.

**AT-12 — the browser test of what invited members reach** (ADR-0149, no
migration): a tenth browser test has an owner invite a Creator and a
Manager, who join from the emailed link with new, verified accounts and see
no Property. Once the owner makes the Creator responsible for one Property,
adds the Manager to a group and creates a third Property in it, each sees
only their own, and any other Property is not found from its address; the
Creator uploads its Property's photos. No product change; the browser tests
find a page's alert inside `main`, apart from Next.js's route announcer.
The plan is complete; its record is `docs/accounts-team-completion.md`.

**Not yet built in Phase 6:** Stripe and sales-assisted billing, subscription cancellation, seats and
storage blocks, upgrade/downgrade, charged disclosure recomposition, the internal
recovery budget, the Cost Safety Guard threshold, and reconciliation/admin
controls. Two decision gates are open: what a customer regeneration costs in
Units, and what happens to a self-service renewal whose payment fails.

## Phase 7 — SaaS operations and production readiness

Scope:

- observability and alerts
- dashboards and support tooling
- backups and restore tests
- retention/deletion automation
- **defense-in-depth rate limiting** (account / organization / IP / endpoint),
  with login brute-force protection
- **real malware scanning**; `PassthroughMalwareScanner` removed from production
- **Google Cloud** deployment: Cloud Run, Cloud Run Jobs, Cloud SQL, Google Cloud
  Storage adapter behind the existing port, Secret Manager, Artifact Registry,
  Cloud Logging/Monitoring, IAM (ADR-0054 Decision 1)
- privileged support access and break-glass, without generic impersonation
- security hardening and threat-model review
- counsel-reviewed terms, privacy, Mode C consent, responsibility boundary,
  versioned legal documents and a published subprocessor list
- provider outage playbooks

Completion criteria: staging production-readiness review passes and
rollback/recovery procedures are tested.

**Production readiness, part 1 (RD-1 to RD-11)** works toward this phase's
scope without completing it: a production build that starts and serves sign-up,
uploads and invitations safely, against local stand-ins for Google Cloud
(`docs/production-readiness-gap-analysis.md`). The product owner approved it on
2026-11-16; nothing is deployed and activation stays BLOCKED.

**RD-1 — the web app's adapters in one place** (ADR-0150, no migration): one
module chooses and builds the web app's storage, malware scanner, email,
image analysis, prompt moderation and image processor, from the environment
alone, and each development adapter refuses production by the configured or
the ambient `NODE_ENV`. The same environment builds the same adapters as
before.

**RD-2a — a production start checked** (ADR-0151, no migration): a
production start of the web app is ended, with its reasons, when its
environment is invalid, only one of the build and `NODE_ENV` says production,
a port's adapter is not one production may use, or `DATABASE_URL`,
`MFA_SECRET_KEY` or `APP_BASE_URL` is not set. Until RD-3, RD-5 and RD-6 add
production adapters, every production start the check sees is refused; one
given `NEXT_PHASE=phase-production-build` is not checked, as Next.js skips
its start hook there. The choice of adapters moves to its own module, so the
check reads it without loading an adapter. RD-2 is split for size; RD-2b
adds the database and the object storage to readiness.

**RD-2b — readiness asks the database and the storage** (ADR-0152, no
migration): the readiness probe asks the database for one query and the
chosen object storage about one key, and reports whether each answered, never
what it threw. It sets no time limit of its own. Liveness loads none of the
database, storage, provider or log code. RD-2 is split further for size:
RD-2c is to propose how readiness is limited, and RD-2d is to make it report
a start that RD-2a could not check.

**RD-2c — readiness limited by its clients' own settings** (ADR-0153, no
migration): the readiness probe asks the database through a Prisma client of
its own, with one connection and limits the client keeps, so a database that
says nothing reads `503` after 3 or 4 seconds when one request asks at a
time. Prisma's engine keeps those limits, and the change adds no timer to
the repository's code. The storage probe keeps its adapter's limits; RD-3 is
to limit the Google Cloud Storage adapter's. The scheduler guard now reads
every app's and package's sources, as text. RD-2d is to make readiness
report a start that RD-2a could not check; where an address the web app's
own database client cannot read is refused is RD-2e's to decide (ADR-0154).

**RD-2d — readiness says what the start check refuses** (ADR-0154, no
migration): readiness gains a `start` check from the start check's own
judgment. A start the check would have refused and did not see, such as
one given `NEXT_PHASE=phase-production-build`, reads `503` with the check's
reasons where its environment can be read, and the server logs them. Every
such start already read `503` by the storage check, or `500` where its
environment fails its schema; the reasons are new but for a missing MFA
key, which the `mfa` check already named, and it stays not ready once RD-3
adds a storage adapter production may use. RD-2 is now in five parts:
RD-2e is to decide where an address the web app's own database client
cannot read is refused.

**RD-2e — readiness asks the web app's own client to connect** (ADR-0155,
no migration): once the database has answered the probe's own client, the
readiness probe asks the web app's own client to connect, so an address
that client cannot read (`P1012`, `P1013`) reads `503` with the code in the
log, where it read `ready`. It is asked last and never beside the probe's
client, and no deadline is set: its first connection waits by its own
settings. The start check does not refuse such an address. RD-2 is complete
in five parts for the web app.

**RD-3a — the Google Cloud Storage adapter's objects** (ADR-0156, no
migration): an adapter for one Cloud Storage bucket, over the Cloud Storage
JSON API through gaxios, stores, reads, checks and deletes objects, and
makes the application's own signed links. A key is called absent only once
a list in the bucket has answered, so a missing bucket is never read as an
empty one. A list is ended by gaxios's own 3-second setting, which decides
how the adapter's `exists` is limited; no deadline is written in the
repository's code. A new CI job runs it against the Cloud Storage emulator.
It has no streamed read and sends no credential, and nothing constructs it.
RD-3 is split for size: RD-3b adds the streamed read, RD-3c the credential,
and RD-3d wires the adapter into the web app.

**RD-3b — the Google Cloud Storage adapter's streamed read** (ADR-0157, no
migration): the adapter reads an object, or one range of it, as a stream
taken only as it is sent. It asks the object's size and generation first,
within gaxios's own 3-second setting, then that generation's bytes alone, so
a key written again before they are read changes nothing read. An object
stored encoded, and an answer that is not the bytes asked for, are refused
by a code; a stream that ends short of its range, or brings a chunk past it,
ends with one. The stream ends at the range's last byte, and the answer is
let go then, on cancel and on failure. The bytes are given no limit. The
adapter is now the whole port, still constructed by nothing.

**RD-3c — the Google Cloud Storage adapter's credential** (ADR-0158, no
migration): for Google's own store alone, the adapter sends every request
the token of the service account the process runs as, asked for from the
metadata server when a request first needs it, within gaxios's own 3-second
setting, and again 240 seconds before its end. The answer is checked, a
token Google answers `401` is let go, and no request is sent without one.
Every request, to the store and for the token, goes on HTTP agents of the
adapter's own, so no proxy variable, and not Node.js's own proxy switch,
sends it elsewhere. A timeout in a production build is read as one. The
adapter reads nothing from the environment, and nothing constructs it; RD-3d
wires it into the web app (ADR-0159).

**RD-3d — Google Cloud Storage in the web app** (ADR-0159, no migration): in
production the web app keeps its objects in Google's own Cloud Storage,
named by a bucket alone, at an origin no setting names, with the token of
the service account it runs as; in development and CI it may keep them in
the Cloud Storage emulator, named by a bucket and an endpoint. Development
never uses Google's store: outside production a bucket needs an endpoint
and one at Google's domain is refused, Google's store is built only where
both `NODE_ENV` values say production, and the emulator is refused where
either does. A bucket beside the shared folder is refused. The production start
check allows Google's store, so a production start is now refused only for
malware scanning and email, and `NODE_DEBUG`, which would write the token,
is refused in production. A real production build was measured reading a
timeout as one. RD-3 is complete; RD-4 gives the worker Cloud Storage.

**RD-4a — the worker's reads and first-wins writes in Google Cloud
Storage** (ADR-0160, no migration): the Google Cloud Storage adapter gives,
beside the web app's port and on the same connections and token, the
worker's view of its bucket. It reads an object as the web app does, its
size and then that generation's bytes, one chunk as the worker asks, and
calls a key absent only once a list shows its bucket is there. It stores a
file only where nothing is stored, in one upload that Cloud Storage refuses
with `412` when an object is there, streamed with its length and its MD5,
which Cloud Storage checks by its documents. It refuses another bucket and
a bucket owner, which Cloud Storage cannot check. Composition, media
validation and the Clean Master store ran on it against the emulator.
The worker is not given it yet: RD-4 is split in three, and RD-4b adds
the staging sink's upload, RD-4c the development pipeline beside the
emulator.

**RD-4b — the staging sink's upload in Google Cloud Storage** (ADR-0161,
no migration): the worker's view takes the four calls the staging sink
makes to store a provider's scene video. The sink is unchanged, and the
worker is not given the view yet. Its
multipart upload is one resumable upload, started with
`ifGenerationMatch=0` so that it is finished only where nothing is stored.
Each part is sent when the next comes, from where the store's bytes end,
and the last with the object's size and MD5. A `412`, at the start or at
the end, reaches the sink as the lost race it reads, so it reads the winner
back. The session's URI, which lets anyone who holds it write, stays in the
adapter. Against the emulator, the unchanged sink published, lost races and
read the winner back. When Google checks the precondition is not in its
documents: part 2 may not let the worker store a scene until a real bucket
shows it is checked at the end.

**RD-4c — the development pipeline beside the Cloud Storage emulator**
(ADR-0162, no migration): given the web app's bucket and endpoint in place
of `SHARED_STORAGE_DIR`, the development pipeline keeps its copies, Clean
Masters and videos in the emulator's bucket, where the web app keeps its
photos. Every seam is given that one bucket, and photo URLs are signed and
read as before. The pipeline refuses both stores together, either Cloud
Storage setting alone and Google's API domain, before anything is opened,
so it never builds Google's store or asks for a token. CI's `database` job
gains the emulator and runs the pipeline's suite on both stores. RD-4 is
complete: part 2 builds Google's store for the worker, in production.

**RD-5a — the ClamAV scanner** (ADR-0163, no migration): a scanner that
sends each photo to a ClamAV daemon over TCP, one connection per scan,
and reads its one answer strictly. Only `stream: OK`, alone and after the
whole photo was sent, is clean; a detection is `INFECTED` with no
signature's name; everything else, a photo the daemon says it did not
read in full included, fails with a code. A connection quiet for 60 seconds is
given up, by the connection's own setting. The upload now goes on only on
a clean verdict, so a scanner that throws fails the photo instead of
leaving it `SCANNING`. CI's `storage` job runs a pinned ClamAV beside the
emulator, and the suite finds EICAR in a ZIP behind a real JPEG. Nothing
builds the scanner yet: RD-5b gives it to the web app.

**RD-5b — ClamAV in the web app** (ADR-0164, no migration):
`CLAMAV_HOST` names the daemon, a DNS name or an IP address with no port,
and `CLAMAV_PORT` its port, 3310 unless set. With a host, the web app
scans every upload with ClamAV, in any environment; without one, with the
test scanner, as before. A production start now allows ClamAV, and only
it, for malware scanning; it is still refused for email until RD-6. Each
scan that could not be completed is logged by its code alone. No readiness
probe asks the daemon. The browser test refuses both settings. RD-5 is
complete.

**RD-5c — the upload panel's Retry** (ADR-0165, no migration): Retry
tries the same photo instead of asking for a new one, so it no longer
costs a new one of the Property's 20 places. A photo the server failed
after storing its bytes is checked again from them; one whose bytes never
arrived is sent the file again through the same photo's new link. A
quarantined or rejected photo is offered no Retry. A failed photo, which
holds no place, is tried again only where the Property has one left.

**RD-6a — the SMTP email sender** (ADR-0166, no migration): an email
sender that hands each email to an SMTP server through nodemailer, one
connection per email, encrypted from the first byte or by STARTTLS
required before logging in, the server's certificate always checked.
No send is pooled or retried, nothing is logged; a failure names one code
and never the server's reply. The library's own limits end a connection
that cannot connect, is not greeted or goes quiet. Nothing builds the
sender yet: RD-6c gives it to the web app.

**RD-6b — Mailpit in CI** (no ADR, no migration): CI's `storage` job
runs Mailpit `v1.33.1`, pinned by digest, a mail catcher that makes its
own certificate, requires STARTTLS, accepts any login and relays nothing.
`pnpm test:smtp` proves the SMTP email sender against it: emails
delivered over STARTTLS with that certificate the only one trusted, one
with Japanese text, an emoji and dot lines, another with a body of the
longest length, each intact; and nothing delivered when the certificate
is not trusted or carries another name, or when the sender is told to
speak TLS from the first byte to a server that speaks STARTTLS. No
setting or behaviour of the product changes.

**RD-6c — the SMTP settings** (ADR-0167, no migration): seven settings
name an SMTP server and what the web app gives it, all or none, never
beside the outbox folder, each refused by a message that repeats no
value. Production refuses `NODE_TLS_REJECT_UNAUTHORIZED`. The address
rule moves to `@app/shared`, so the settings and the sender judge an
address alike. The browser test refuses every SMTP setting. Nothing uses
the settings yet: RD-6d gives the web app the SMTP sender.

**RD-6d — SMTP in the web app** (ADR-0168, no migration): with
`SMTP_HOST` set, the web app hands every email to the SMTP server, in any
environment; without it, the outbox or nothing, as before. A production
start now allows the SMTP sender, and only it, for email, so a
production environment can pass the start check; passing it does not
show that an email can be delivered. Each send that fails is logged by
its code alone. RD-6 is complete.

**RD-7a — the rule of the abuse limits** (ADR-0169, no migration): the
rule by which every limit will count an attempt before the step it
guards, in one PostgreSQL row per limit and subject from RD-7b, with no
broker and no timer. A window starts at its first hit, or when a cooldown
ends; the hit after the limit is refused, and for sign-in-like
limits starts a cooldown that doubles up to a cap while cooldowns follow
each other. Only a success gives a hit back. The rule is a set of cases
every store must pass; an in-memory store passes them now. Nothing is
limited yet: RD-7b to RD-7e add the table, the settings and the routes.

**RD-7b — the abuse-limit counters in PostgreSQL** (migration 35): the
`rate_limit_counters` table and the store that decides each hit in one
statement, from the row as it was, and deletes up to two expired rows of
other keys. It passes the same cases as the in-memory store, loses no
count when 200 hits arrive at once, and stores times as UTC whatever the
session's zone. Nothing uses it yet: RD-7d builds it into sign-in.

**RD-7c — rate-limit settings and the client address** (ADR-0170, no
migration): five settings, one per limit, each `count/seconds` with a
documented default (the approved values, and the CTO's for MFA codes and
per-IP reset emails) and no way to turn it off, become six policies;
sign-in and MFA codes get a cooldown that doubles from the window up to
an hour, or stays at a window longer than that. A
request's client address is read from the entry of `X-Forwarded-For`
that `FORWARDED_FOR_TRUSTED_ENTRIES` names, which a production start now
requires, RD-11's production-mode test included; IPv6 counts by /64.
Every subject is an HMAC under a key
derived from `SESSION_SECRET`. The browser test runs the defaults.
Nothing is limited yet: RD-7d adds the limiter that hits one attempt's
keys and wires it into sign-in, RD-7e into the emails.

**RD-7d — sign-in and wrong MFA codes are limited** (ADR-0171, no
migration): the limiter hits one attempt's keys in order, the client
address's first, and at the first refusal gives back the earlier hits.
Sign-in is counted per client address and per typed address, whether or
not an account uses it, before the password is looked up; a right
password forgets the address and gives back the client address's hit.
Wrong MFA codes, authenticator or recovery, are counted per user across
sign-ins, and an accepted code forgets them; a refusal keeps the
sign-in. A refusal answers on the form with the wait in minutes, is
logged by code and is not audited; a limiter that cannot answer refuses,
though a code it accepted stays accepted.
The limiter has its own small database client, whose statements the
database ends after a second. Turning MFA off and confirming its set-up
are not limited.

**RD-7e — reset and verification emails are limited** (ADR-0172, no
migration): a reset request is counted per client address and per typed
address, whether or not an account uses it, before any lookup, and a
refused one says "Too many reset requests. Try again in N minutes." the
same for every address; any other request still answers that a link was
sent if an account uses the address. Verification emails, sign-up's
included, are counted per account address; a refused one sends nothing
and the verify page says when to ask again, sign-up keeping the account.
A limiter that cannot answer sends nothing. A completed reset clears the
address's held sign-in. Sign-in checks a password against a placeholder
hash for an address without an account, as its comment said; sign-up
still tells which addresses have accounts. RD-7 is complete; the other
limits wait for RD-8.

**RD-8a — work limits per account, and sign-up per client address**
(ADR-0173, no migration): RD-8 has started. ADR-0173 decides all of
RD-8: signed-in work is limited per account only, with no organization
key, in plain windows that count every request and give nothing back,
on a limiter client of its own; JSON refusals answer 429. RD-8a builds
only sign-up's limit: where a client address is configured, the 61st
sign-up from it within the hour, by default, is refused before its form
is read, and never shows a limiter's own error text; sign-in and its
code step no longer show it.
Planned, not done: RD-8b the signed-in limiter client, the JSON answer
and uploads; RD-8c invitations; RD-8d analysis; RD-8e downloads; RD-8f
generation start; RD-8g Unit purchase and the records that close RD-8.

**RD-8b — uploads are limited per account** (ADR-0173, no migration):
upload links, retries and checks share one count per signed-in account,
1,000 a day by default, taken after the session and body checks and
before the service, on a limiter client of its own, so a flood on
sign-in cannot hold it. A refusal answers 429 with `Retry-After`, the
wait in seconds, and its text in hours above 120 minutes; the upload
panel's Retry no longer sends the file again after a refused check.
Planned, not done: RD-8c invitations; RD-8d analysis; RD-8e downloads;
RD-8f generation start; RD-8g Unit purchase and the records that close
RD-8.

**RD-8c — invitations are limited per account** (ADR-0173, no
migration): each invitation is counted per inviting account, 50 a day by
default, failed ones included, after the session and the form's role
are checked and before the membership service, so a refused one keeps no
invitation and sends no email. The members page says "Too many
invitations." with the wait, in hours above 120 minutes; a limiter that
cannot answer reads as invitations not being sendable right now, with
nothing saved. Another member of the organization keeps its own count.
Planned, not done: RD-8d analysis; RD-8e downloads; RD-8f generation
start; RD-8g Unit purchase and the records that close RD-8.

**RD-8d — analyses are limited per account** (ADR-0173, no migration):
a photo's analysis and its refresh share one count per signed-in
account, 300 an hour by default, failed ones included, taken after the
session and body checks and before the photo is looked up, so a refused
one reads no photo and calls no analyzer. A refusal answers 429 with
`Retry-After`; the review page's analyze button stops its run and shows
"Too many analysis requests." with the wait once, and the photos left
stay offered. A limiter that cannot answer refuses with the route's own
error. Another member of the organization keeps its own count.
Planned, not done: RD-8e downloads; RD-8f generation start; RD-8g Unit
purchase and the records that close RD-8.

**RD-8e — downloads are limited per account** (ADR-0173, no migration):
a video download and a photo download link share one count per
signed-in account, 60 an hour by default, failed ones included, taken in
the routes after the session and form checks and before any link is
signed or audited. A refused video download returns to the project
page, which says "Too many downloads." with the wait; a refused photo
link answers 429 with `Retry-After`. A limiter that cannot answer
refuses with the route's own failure. Page renders that sign thumbnails
or the video preview are not counted. Another member of the
organization keeps its own count.
Planned, not done: RD-8f generation start; RD-8g Unit purchase and the
records that close RD-8.

**RD-8f — video starts are limited per account** (ADR-0173, no
migration): each start of a video counts once per signed-in account, 30
an hour by default, failed and refused ones included, taken in the route
after its 404 check, the session and the form, and before the start
service, so a refused start reserves no Unit and writes no job. It
returns to the start page, which says "Too many video starts. Nothing
new was started." with the wait. A limiter that cannot answer refuses
with the start page's own failure text, reserving nothing. The route
still answers 404 outside development with the test provider, and
counts nothing there. Another member of the organization keeps its own
count.
Planned, not done: RD-8g Unit purchase and the records that close RD-8.

**RD-8g — Unit purchase approvals are limited per account** (ADR-0173,
no migration): each approval of an additional Unit package counts once
per signed-in account, 10 an hour by default, failed and refused ones
included, taken in the route after the session and the form and before
the purchase service checks the permission, so a member without
`billing.manage` is bounded too, and a refused approval buys nothing
and writes no audit. It returns to the buy page, which says "Too many
purchase approvals. Nothing new was bought." with the wait. A limiter
that cannot answer refuses with the buy page's own failure text, buying
nothing. A body that is not a form now returns to the buy page as
unreadable instead of failing. Another member of the organization keeps
its own count. RD-8 is complete: sign-up is limited per client address,
and invitations, uploads, analysis, video starts, downloads and Unit
purchase approvals per account; what it leaves open is in `TODO.md`,
"Open in RD-8".

**RD-9a — the origin check compares with `APP_BASE_URL`** (ADR-0174,
no migration): RD-9 has started. ADR-0174 decides all of RD-9: every
cookie-based change checks its origin first, `PUT /api/storage/upload`
alone excepted; fixed security headers and an API policy in
`next.config.mjs`; a nonce-based page policy in a middleware. RD-9a
builds the comparison: where `APP_BASE_URL` is set, a change is
accepted only from exactly its origin, scheme and port included; a
production server without it refuses every change; elsewhere the host
rule stays. Each refusal is logged by its reason, and a test of every
route file names the 24 handlers RD-9b and RD-9c are to check.
Planned, not done: RD-9b the signed-in work routes; RD-9c the sign-in
and account routes and MFA; RD-9d the fixed headers and the API policy;
RD-9e the page policy and the records that close RD-9.

**RD-9b — the signed-in work routes check their origin** (ADR-0174, no
migration): the upload, analysis and review, video-project and
storyboard routes and the organization's MFA requirement refuse a post
from another origin, or with none, with `403` before they read the
session, count a limit or read the body; 31 of the 45 mutating handlers
now check. Planned, not done: RD-9c the sign-in and account routes and
MFA; RD-9d the fixed headers and the API policy; RD-9e the page policy
and the records that close RD-9.

**RD-9c — the sign-in and account routes check their origin**
(ADR-0174, no migration): sign-in and its code step, sign-up, sign-out,
the four MFA routes through `mfaRoute`, organization creation, the
password reset routes and the email verification routes refuse a post
from another origin, or with none, with `403` before they read the
session or the body, count a limit or send an email. 44 of the 45
mutating handlers now check; `PUT /api/storage/upload`, authorized by
its token alone, is the one exception, and the test of every route file
keeps it so. Planned, not done: RD-9d the fixed headers and the API
policy; RD-9e the page policy and the records that close RD-9.

**RD-9d — fixed security headers and the API policy** (ADR-0174, no
migration): `next.config.mjs` sends `nosniff`, a
`strict-origin-when-cross-origin` referrer policy, `X-Frame-Options:
DENY`, a `Permissions-Policy` that keeps fullscreen for the video
player, and COOP and CORP `same-origin` on every answer; every `/api`
answer gets `default-src 'none'; frame-ancestors 'none'; sandbox`, which
contains the download route's own policy; a build run under
`NODE_ENV=production` adds HSTS for the app's own host; `X-Powered-By`
is gone. No header a handler decides per answer is set there. Planned,
not done: RD-9e the page policy and the records that close RD-9.

**RD-9e — the pages' Content Security Policy** (ADR-0174, no
migration): a middleware gives every page a policy with a new nonce per
request, which Next.js puts on its scripts: scripts run only with the
nonce or when one that has it loads them, styles may be inline, images,
video, fonts and connections come from the app alone (images also from
`data:`), forms post only to it, and no site may frame a page. `next
dev` adds `eval` and its Fast Refresh socket. `/api` keeps the
configuration's own policy, and no answer gets two. Every browser test
now fails on anything the policy refuses while it runs. RD-9 is
complete: RD-9a
(#207) the comparison with `APP_BASE_URL` and the refusal log, RD-9b
(#208) the signed-in work routes, RD-9c (#209) the sign-in and account
routes, RD-9d (#210) the fixed headers and the API policy, and RD-9e
the page policy; what it leaves open is in `TODO.md`, "Open in RD-9".
RD-10 adds the container images.

**RD-10a — the web app's container image, built and smoked in CI**
(ADR-0175, no migration): RD-10 has started. ADR-0175 decides the rules
every image keeps: one base, `node:22-trixie-slim` pinned by digest; no
build argument, `HEALTHCHECK`, proxy, secret or setting in the image; a
numeric non-root user; an ignore file of its own; built in CI and
pushed nowhere. `apps/web/Dockerfile` builds the standalone server from
the lockfile with `NODE_ENV` unset, refusing a `.env` and requiring
Prisma's OpenSSL 3 engine, and runs it as uid 1000 through an
entrypoint that strips `NEXT_PHASE`. The new `web-image` job runs it
with no network and a read-only root: it refuses a production start
without settings and with `NEXT_PHASE`, and with stand-in settings
serves liveness with HSTS and a page with a nonce; readiness answers
`503`, its database probe having asked. A text guard holds the rules.
A pull request shows 12 checks. Planned, not done: RD-10b redirects to
a path; RD-10c the worker image and the records that close RD-10.

**Next.js 15.5.28** (added by the CTO after RD-10a, no migration):
`next` 15.5.22 → 15.5.28 fixes six of its nine advisories, the three
critical among them, and `images: { unoptimized: true }` turns off the
image optimizer, which the app never used; the image's smoke now checks
that `/_next/image` answers `404`. Not 15.5.29: it drops a route
handler's `Content-Length` (ADR-0115 Decision 3), and the three
advisories fixed only there do not apply. `sharp`, `zod` and the
`postcss` that `next` pins stay open in `TODO.md`.

**RD-10b — route handlers redirect to a path** (ADR-0175 Decision 7,
no migration): RD-10a's CI measured sign-out redirecting to
`http://0.0.0.0:3000/login`, not the `Host` it was asked on, which a
browser refuses after a form post under `form-action 'self'`. The 30
route files that redirect now send a path through one helper,
`apps/web/src/lib/redirect.ts`, which answers `303` and refuses a path
that resolves to `//`, except the download route's adapter-signed
storage link, which must be `https:`; no status changed. A guard test
holds that no source file passes `request.url` to a redirect and that
every redirect goes through the helper, and CI asks the image through
another host name and requires `Location: /login`. Planned, not done: RD-10c the
worker image and the records that close RD-10.

**Unknown request failures logged** (added by the CTO after RD-10b,
ADR-0177, no migration): a request answered for a reason the app does
not know, or with a 5xx `AppError`, now leaves one `error` line from
the component `request`, where a logged catch takes it: its route, the
`requestId` a JSON answer sends, the error's name and code and its
cause's name, never its message. `appErrorToResponse`, the six form
fallbacks, sign-up's and sign-out's catches, the two routes that
rethrow, the five Property pages and the security page write it; an
error no catch takes still reaches only Next.js's raw output. The
limiter's failure, where `withoutLimiterText` wraps it (sign-in, its
code step and `limitJsonRequest`), is named `RateLimiterUnavailable`
and keeps its original's code and name. A parsed guard holds every
catch of a route file, server page and `lib/mfa.ts` to one of four
shapes: it logs first, reads a body, rethrows all but a code whose
default status is 4xx (pages only), or is the one listed exception.
CI signs in against the image's stand-in database and requires the
line, with nothing typed or secret in the log. No answer changed.
Planned, not done: RD-10c, then RD-11, which reads the server's log for
these lines.

**RD-10c — the worker image's runtime layer** (ADR-0176, no migration):
`apps/worker/Dockerfile` builds an image of ADR-0175's base, Debian 13's
FFmpeg, its version floating within the release, and the six disclosure
images at `/app/assets/disclosure` with a checksum list that a test
holds equal to `DISCLOSURE_LAYER_ASSETS`. It holds no worker code: its
default command exits 2, saying the worker has no production runtime
until part 2, and `worker-image-check` requires FFmpeg's series `7.1`,
`libx264` and the six checksums. The new `worker-image` job runs the
media suites on that very FFmpeg stage with no network, the check and
the refusal with no network and a read-only root, and pushes nothing;
this amends ADR-0072 Decision 6, and composition stays dormant. The
guard test lists the worker's Dockerfile and holds its job step by
step. A pull request shows 14 checks. Not measured before CI: the
image's build and the suites on Debian 13's FFmpeg. CI's first build
found Debian's FFmpeg 7.1.5 writing a 3.5 s master as 3,467 ms; both
encodes now state the profile's frame rate with `-r` (ADR-0176
Decision 8), and no tolerance changed. RD-10 is complete:
RD-10a (#212) the rules and the web image, RD-10b (#214) relative
redirects, and RD-10c the worker image; what it leaves open is in
`TODO.md`, "Open in RD-10". Planned, not done: RD-11.

**RD-11a — the production image against stand-ins** (ADR-0178, no
migration): the `production-mode` job runs the web image as built behind
a TLS front, Google's names aliases of stand-ins on a network with no
way out, and requires readiness `ready` and a clean log; a pull request
shows 16 checks. Not measured before CI: every Docker step. Planned, not
done: RD-11b, RD-11c.

**RD-11b — the browser through the front** (ADR-0178, no migration):
the job then runs Chromium against the image: sign-up verified from
Mailpit, MFA, a plan, three photos stored in the emulator, a disguised
EICAR file quarantined, a photo read whole and in ranges, a colleague
joining by invitation, a second sign-in, and the production page
policy; then six sign-ins hold the client address's limit, the
database is stopped and started again, and the server's log is
reported by its fields; it is printed only when it holds none of the
run's listed values. Measured locally on a production build behind the
front against PostgreSQL, fake-gcs, Mailpit and ClamAV, with Chromium
build 1243 standing in for revision 1194: the spec, the limit and the
outage passed, and the log report passed once nodemailer's raw line,
seen only in the lab's network, was removed (`TODO.md`, RD-11b). Not
before CI: every Docker step, the Chromium Playwright pins, and the
artifact upload. Planned, not done: RD-11c.

**RD-11c: the completion report** (no ADR, no migration): documents only.
The plan is complete; its record is
`docs/production-readiness-completion.md`.

Production readiness, part 2, approved by the product owner on
2026-11-26: `docs/production-readiness-part2-gap-analysis.md`.

**PT-6a — CI once per commit** (ADR-0179, no migration): the workflow runs
on `pull_request` and on `push` to `main` only, so a pull request's commit
runs once and shows eight checks; a newer commit cancels its pull
request's run. `database` and `e2e` run `production-mode`'s pinned
PostgreSQL. Not measured before CI: the cancellation itself. Planned, not
done: the rest of part 2.

**PT-6c — `sharp` 0.35.5 and two patch overrides** (no ADR, no
migration): `sharp` 0.33.5 to 0.35.5, and pnpm overrides lifting
`nanoid` and `source-map-js` to their fixed patch releases;
`pnpm audit --prod` goes from 16 findings to 8
(`docs/api-changes-pt-6c.md`). It lands before PT-6b's image scan. Not
measured before CI: `sharp` 0.35.5 inside the Debian 13 images.

**PT-6b — each image scanned in its job** (ADR-0180, no migration):
`web-image` and `worker-image` each save the image they tested, write
its SBOM with Syft and scan it with Grype, both pinned by tag and
digest; the scan lists every finding and fails on a fixable critical
one. Only the database fetch has a network; nothing is kept or pushed;
still 8 checks. Not measured before CI, since nothing could be pulled
here: whether the scanners run under the job's flags, the baseline,
each step's time, the disk and the database's size; the first run is
the measurement. The scanners' signatures are not yet verified.

**PT-6d — `zod` 4.6.7** (no ADR, no migration): `zod` 3.25.76 to
4.6.7, its one high advisory fixed; `pnpm audit --prod` goes from 8
findings to 7 (`docs/api-changes-pt-6d.md`). Over 3,646 measured
environments the schema takes and returns what it did, but for a
number setting of 2^53 or more, now refused; some of `zod`'s own
refusal texts changed, and a fraction or an infinity in a number
setting now hides the cross-field refusals until it is fixed. Not
measured before CI: the browser and database suites, and `zod` 4
inside the built server chunks and the worker start.

**PT-7a — `severity` for Cloud Logging** (ADR-0181, no migration): a
log line starts with `severity` (`DEBUG`, `INFO`, `WARNING` or
`ERROR`, LogSeverity's own names) where it had `level`, and a caller's
field can no longer write `severity`, `level`, `message`, `time`, the
other time keys, `httpRequest` or a `logging.googleapis.com/` key; the
other fields keep the caller's order (`docs/api-changes-pt-7a.md`). The
production-mode log report reads `severity`. Not measured: how Cloud
Logging reads the line, since nothing is deployed; G1 is the first
measurement. The message still bypasses `redact` (PT-7a2).

**PT-7a2 — A log message is a constant** (ADR-0182, no migration): a
new guard parses apps and packages and requires every `.debug`,
`.info`, `.warn` or `.error` call not on `console` to take a constant
message, apart from three listed stream `controller.error(...)` calls;
every logger call already did. The message also goes through `redact`
as a backstop, and `redact` now drops a URL's user name and password
when it has no query (`docs/api-changes-pt-7a2.md`). Still open: a URL
inside a longer field string, and whether value patterns are wanted
(`TODO.md`).

**PT-7a3 — Liveness names the Cloud Run revision** (ADR-0183, no
migration): `GET /api/health` answers `revision` between `version` and
`time`: Cloud Run's `K_REVISION` when it matches
`^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`, otherwise `null`, read on each
request (`docs/api-changes-pt-7a3.md`). The probe takes no token, so it
shows the service name and a deploy count; readiness only was weighed
and not chosen. Not measured: a real revision name, since nothing is
deployed; G1 is the first measurement. Still open: whether and how
liveness names the build commit, which reaches the image today only as
a label the process cannot read and not through an `ARG` (ADR-0175
Decision 3), and the worker's own names on a Cloud Run job or worker
pool (`TODO.md`).

**PT-7a4 — A production start refuses the settings that widen what
Node.js trusts** (ADR-0184, no migration): where `NODE_ENV` is
production, the environment schema refuses a non-empty
`NODE_OPTIONS`, `NODE_USE_SYSTEM_CA` or `OPENSSL_CONF`, one line per
name and no value (`docs/api-changes-pt-7a4.md`). `NODE_OPTIONS` is
refused whole; a later flag needs a new ADR with an allowlist.
`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR` and
`NODE_USE_ENV_PROXY` stay accepted. CI's web-image job runs the image
with all three and greps the three lines; the worker's refusal is held
by `bootstrap.test.ts` alone, since its image runs no Node.js. Decided
before the deployment's layout; G1 may amend it. Not measured against
the image's Node.js by digest. Still open: reporting
`NODE_EXTRA_CA_CERTS` at a production start, and `OPENSSL_MODULES`
and `OPENSSL_ENGINES` (`TODO.md`).
*Amended in PT-14a2: `bootstrap.test.ts` is gone with the bootstrap;
the worker's loader, `loadWorkerEnv`, refuses those settings on the raw
environment (ADR-0237 Decision 1), held by `worker-env.test.ts`.*

**PT-7b1 — A request error Next.js answers is logged as one JSON
line** (ADR-0185, no migration): `instrumentation.ts` exports
`onRequestError`, which in the Node.js runtime writes one `error` line
of the component `request`, `"Next.js answered a request that
failed"`, for every error no catch took, a 4xx `AppError` included: the
method and the route's pattern, the route's type and render source,
the error's name and code, its cause's name and a digest of digits;
never the path, query, headers, message or stack
(`docs/api-changes-pt-7b1.md`). Measured on the built standalone
server for a route handler and a server component. Next.js's raw print
stays, and the middleware and errors outside a request get no line;
both are PT-7b2's. Not measured: how Cloud Logging reads the line (G1).

**PT-7b2 — The web server prints no raw error or warning line**
(ADR-0186, no migration): once the start check passes, a production
Node.js server's `console.error` and `console.warn` write one line of
the component `console`, never the raw text: the first error's name,
code and digest and at most 50 stack frames, never its message, and
nodemailer's two warnings, matched exactly (`docs/api-changes-pt-7b2.md`).
Measured on the built standalone server: stderr empty. Not covered:
`console.log`, `info` and `debug`, `process.stderr.write`, the worker.
The CI step is PT-7b3's.

**PT-7b3 — The production-mode job answers one error no catch takes**
(ADR-0187, no migration): after the database's outage, a same-origin
multipart sign-in with no boundary makes the web image's
`request.formData()` throw a `TypeError` outside the route's `try`; the
step requires `500`, and the log report requires exactly one `console`
and one `request` `ERROR` line for it and still fails on any raw line
(`docs/api-changes-pt-7b3.md`). Measured on the built standalone
server: `500`, stderr empty, the report's "No finding". The Docker job
itself first runs in the pull request's CI.
The same PR gives the browser tests' `next dev` a heap limit of 70% of
the machine's memory, capped, after it restarted near Next.js's own
limit and lost a request; the `e2e` job now fails a run in which it
restarted (`docs/decisions/TODO.md`).

**PT-7c1 — The 404 page renders per request, so its scripts carry the
nonce** (ADR-0188, no migration): the root layout exports
`dynamic = "force-dynamic"`, so `/_not-found` is no longer prerendered
and a production build's 404 puts the request's nonce on every script;
Next.js's own 404 markup stays (`docs/api-changes-pt-7c1.md`).
Measured from `next start`: 11 scripts and none nonced before, 9 of 9
after. CI's `web-image` probe and the `production-mode` spec, which
now opens the 404 in Chromium under the violation guard, hold it. Each
404 now costs a render. A production build also sends the API policy
on `/_next/` and `/favicon.ico`, which the middleware skips, so an
unknown address there is no longer a page without a policy; `next dev`
is unchanged. HSTS `includeSubDomains` and `preload` wait on
the product owner's domain decision (T2) as PT-7c5, so PT-7c is not
done until PT-7c5 is done or dropped.

**PT-7c2 — Browsers report page policy violations to an endpoint that
logs only categories** (ADR-0189, no migration): `POST /api/csp-report`
takes `application/csp-report` and `application/reports+json`, reads
a body only until it passes 16 KiB with a reader that never throws,
and answers `204`, `400`, `413` or `415`
(`docs/api-changes-pt-7c2.md`). Reports from
pages not on `APP_BASE_URL`'s origin are dropped; the rest are counted
by five categories, and a request writes one `INFO` line only when a
category's count in that instance reaches a power of two, so 4,104
keys bound the lines with no clock and no limiter. It reads no cookie,
session or database, and logs no address, token or nonce. `zod` joins
the web app. Nothing reports to it until PT-7c3, which also takes the
`page` category, moved there because this milestone passed its size.

**PT-7c3 — The page policy reports to the endpoint** (no new ADR;
ADR-0189's "Built in PT-7c3"; no migration): both page policies end
with `report-uri /api/csp-report; report-to csp`, and every page
answer carries `Reporting-Endpoints: csp="/api/csp-report"`, relative,
so the middleware reads no setting; the API policy reports to nothing
(`docs/api-changes-pt-7c3.md`). Chromium was measured to resolve the
relative address over `https`, and over plain `http` to register no
endpoint and then post nothing for a policy naming `report-to`, so
`next dev` pages report nothing. The line gains the `page`
category, the route pattern from the app's 17 pages or `(other)`,
which raises the key bound to 73,872. A browser test proves a real
`report-uri` post and its `204`; the production-mode job posts one
report of each kind, a hand-built one naming another origin's page
that must write no line, and one too large, with a run-unique mark the
log must not hold. A real browser's report from a second origin was
measured once, outside CI, against the endpoint's function: it
arrived, naming that origin's page, and wrote no line.

**PT-7c4 — Pages upgrade insecure requests; HSTS for subdomains waits
for the domain** (ADR-0190, no migration): the production page policy
ends with `upgrade-insecure-requests`; `next dev`'s and the API policy
are unchanged (`docs/api-changes-pt-7c4.md`). Measured in Chromium 153
on a production build: through a TLS front `/login` and the 404
hydrate with no refusal; over plain `http` a loopback address is not
upgraded, and the one non-loopback name tried (`app.pt7c4.test`) lost
its own files; other names are expected to *(inference)*. HSTS stays
`max-age=31536000`; a test holds its grammar (at least a year,
`includeSubDomains`, `preload` only beside it, `max-age=0` refused).
ADR-0190 writes the rule for PT-7c5, which waits on the product
owner's domain decision (T2). PT-7c is done in code, and not done until
PT-7c5 is done or dropped.

**PT-8a — Migrations are append-only; CI checks the applied checksums**
(ADR-0191, no migration): the `database` job checks out the first
parent too and refuses a change to any migration that parent held: an
edit, a rename, a deletion, a changed lock file, or a new name that
sorts before the last or breaks the naming rule
(`docs/api-changes-pt-8a.md`). After the fresh apply it compares every
applied row's checksum with the committed file's SHA-256. Prisma itself
passed an edited applied file and an out-of-order new one (measured).
No unseeded upgrade is added: under the guard it would run the same SQL
as the fresh apply. The seeded upgrade is PT-8b's. The first parent
stands for the previous release until production records its own.
Still 8 checks.

**PT-8b1 — CI upgrades a seeded database to the head's migrations**
(no ADR: ADR-0191 Decision 4's "Built in PT-8b"; no migration). A new
`database` step creates `revt_upgrade`, applies the migrations up to 35
from a folder holding only them, seeds it, applies the head's set, and
fails if a seeded row or value is lost, a checksum differs, or
`pg_dump --schema-only` differs from the fresh database
(`docs/api-changes-pt-8b1.md`). The seed sits at the last migration,
so today the head's deploy applies nothing after it (measured: "No
pending migrations to apply"): the step guards migrations from 36 on,
and 1–35 are not run against seeded rows. The seed fills the identity,
membership, billing, Unit entitlement, add-on and purchase, invitation,
MFA, rate-limit and audit tables, adversarially but validly; a coverage
test lists the other 21 for PT-8b2. Rehearsed by hand: a `NOT NULL`
column without a default and a unique index over shared values each
fail it, and pass on the fresh apply. Still 8 checks.

**PT-8b2 — The seed covers every table** (no ADR: ADR-0191 Decision
4's "Built in PT-8b"; no migration). The seed at migration 35 gains 215
rows in the 21 tables PT-8b1 left: properties, media and analyses,
projects and storyboards, jobs, reservations and their allocations,
scenes, requests and attempts, pricing and FX snapshots, media and
deliverable validations, failure resolutions, deliverable versions,
inputs, compositions and Clean Masters, and transition events
(`docs/api-changes-pt-8b2.md`). Measured with a catalog query: every
value of their 38 enum columns, `NULL` and a value in each of their 127
nullable columns, not every combination the CHECKs allow; the seed's
header names the rules that tie columns together. `check.sql` checks
them, and the coverage test now requires every table to be seeded.
Rehearsed by hand: a `NOT NULL` column on `scene_generations`, a
tightened job-state CHECK, an `UPDATE` on reservations, a unique index
on deliverable inputs and a composition counter CHECK each fail it; a
plain index passes. Still 8 checks.

**PT-8c — The migration image** (ADR-0192, no migration):
`packages/database/Dockerfile` builds an image of the Prisma CLI, its
six packages and both OpenSSL 3 engines, `schema.prisma` and the
migrations, copied by two lines, running `migrate deploy` by default
(`docs/api-changes-pt-8c.md`). A new `migrate-image` job builds it,
checks its user, files and command, compares every file under
`/app/prisma` with the commit's by path and SHA-256, runs the CLI with
no network and a read-only root to `P1001`, and scans it. Measured
locally on a rehearsal copy: a flattened `COPY`, a missing, changed or
extra migration file each fail the comparison, and the image applied
all 36 migrations to a throwaway PostgreSQL. It is never pushed; PT-8d
runs it in `production-mode`, and the production job is PT-10's. Now
9 checks.

**PT-8d — `production-mode` migrates with the image** (no ADR:
ADR-0192 Decision 6's "Built in PT-8d"; no migration). The job builds
the migration image beside the web one and runs it on its internal
network, read-only, with no capability, against its PostgreSQL 16,
given only the web app's database address in a file of its own
(`docs/api-changes-pt-8d.md`). The first run must print "`<N>`
migrations found in prisma/migrations", N counted from the checkout,
N "Applying migration" lines and "All migrations have been
successfully applied."; the second "No pending migrations to apply.";
`migrate status` must exit 0. Each log is printed only after it is
checked for every value of the run. The runner keeps its database
address for the browser's own reads and no longer migrates. Measured
locally against the job's pinned PostgreSQL, with a rehearsal build of
the image (a local base tag, the agent's CA in the build stage, no
`apt-get` in the runtime stage; `/app/prisma` the same as the
checkout's by path and SHA-256): the step passed, and failed on a
flattened image, an image missing the newest migration, a database
not empty, a listed host name, a missing image (Docker's reason
printed) and a stopped database. The committed Dockerfile's first run
in this job is the pull request's CI. Still 9 checks.
*Amended in PT-8e — the forward-fix procedure, a target not in force
(ADR-0193, no migration): `migration-notes.md` gains "Running
migrations in production, and fixing forward", not in force until
PT-10/G1 provide the job and G2 the rollout (`docs/api-changes-pt-8e.md`).
It supersedes, for any shared or production database, the earlier
"Rolling back" notes that drop objects, delete history rows or revert.
Triage reads the history table; a cut-off run is resolved only after
its catalog is compared with scratch databases built up to the file and
up to the one before, since `migrate diff` and `migrate status` passed
a wrong `resolve --applied` (measured). `tests/migrations/rules.ts`
checks every migration after 35 offline: no transaction statement,
`CONCURRENTLY` alone, a "Safe with the previous build" line; none is
after 35 yet. Still 9 checks.*
*Amended in PT-8f — CI rehearses fixing a failed migration forward (no
ADR: ADR-0193 Decisions 6 and 7; no migration;
`docs/api-changes-pt-8f.md`). The exception path is built: a reviewed
allow-list, `packages/database/prisma/migration-replacements.txt`,
shipped empty, which `append-only.sh` honours only for an entry and an
ADR both new in the pull request, letting only that `migration.sql`
differ. A new `database` step, on a throwaway database, makes a fixture
fail (`P3018`, then `P3009`), fixes it forward through the allow-list
and checks status, checksums and the catalog, then shows a fixture with
a `COMMIT` keeping what preceded it, and resolves nothing. The killed
run stays documented from the lab only. Row PT-8 is done in code;
production's migration job, its first run and the rollout remain
PT-10's, G1's and G2's. Still 9 checks.*
*Amended in PT-1 — no plan, no upload (ADR-0194, no migration;
`docs/api-changes-pt-1.md`), the first launch-gate milestone. An
organization with no `organization_subscriptions` row gets no upload
link, no retried link and no completion: `VALIDATION_FAILED` with
`details.reason` `NO_PLAN`, after the permission and the Property's
reach, audited as `asset.upload_refused`. A plan not yet started is a
plan; a Property needs none. The completion check is a backstop for a
link signed by the previous build and a `FAILED` row. ADR-0194 records
the product owner's answers Q1 to Q17 of 2026-11-27 and takes the
+50 GB block out of the launch gates (Q11). The storage cap is
PT-2a to PT-5c; the gates are complete in code only when all have
merged. Run locally on PostgreSQL 16: the database suite and this
browser test, with the machine's Chrome for Testing 153 in place of
Playwright's Chromium.*
*Amended in PT-2a — the sizes a photo keeps (ADR-0195, migration 36,
`00000000000036_media_asset_byte_facts`; `docs/api-changes-pt-2a.md`).
A photo's row keeps the size its link was asked for, written once, the
uploaded original's size and the thumbnail's, beside `sizeBytes`, whose
meaning is unchanged. The link refuses a size that is not a safe
positive integer. Rows from before keep NULL (Q12). Nothing counts the
sizes yet: PT-3a does. Migration 36 is the first that ADR-0193's rules
judge. Run locally on PostgreSQL 16: the database suite.*
*Amended in PT-2b — an upload's refused original is not kept
(ADR-0196, no migration; `docs/api-changes-pt-2b.md`). Once a photo's
completion writes `REJECTED` or `QUARANTINED`, its `original.bin` is
deleted (Q17); a failed delete still returns the photo, logs the code
`ORIGINAL_NOT_DELETED` with the asset's id, and is audited as
`originalDeleted: false`. `READY` originals stay (Q4); `FAILED`
originals and a review-rejected photo's files stay until Owner call 2
is answered. Run locally on PostgreSQL 16: the database suite.*
*Amended in PT-2c1 — the storage port's create-only write (no ADR, no
migration; `docs/api-changes-pt-2c1.md`), the first half of PT-2c, split
from the route because the whole would pass about 500 lines. Every
store gains `putObjectIfAbsent`: Cloud Storage with
`ifGenerationMatch=0`, the shared folder by an exclusive link, the
in-memory store by one map check. An object already stored is kept and
answered `ALREADY_EXISTS`. Nothing calls it yet; PT-2c2 routes the
storage `PUT` through it, with ADR-0197. Not run locally: the emulator
suite, which needs Docker (CI's `test:gcs` runs it).*
*Amended in PT-2c2 — one upload link, one write (ADR-0197, no
migration; `docs/api-changes-pt-2c2.md`). The storage `PUT` writes only
for a waiting photo (`PENDING_UPLOAD`, no deletion requested, its
Property not deleted), answering any other case as an expired link; no
more than the declared size (`413`); and only where nothing is stored
(`409`, nothing replaced). A retry deletes the stored original before
it signs. One residue, an original re-created after a refusal, goes to
the data-lifecycle reconciliation. Run locally on PostgreSQL 16: the
database suite and the upload browser test.*
*Amended in PT-3a — caps and the usage figure, no enforcement yet
(ADR-0198, no migration; `docs/api-changes-pt-3a.md`). The catalog
holds each plan's cap in bytes (50, 200 and 500 GB, 1 GB = 10^9),
pinned to ADR-0053's table. One statement sums an organization's usage:
`READY` photos' original, normalized and thumbnail, in-progress photos'
declared size, and each project's current delivered video, leaving out
requested deletions and deleted Properties. Pure `storageStanding` and
`admitsUpload` compare in integers. Owner calls 1 and 2 are unanswered:
a photo rejected in analysis review counts as `READY`, a `FAILED` one
counts 0. Nothing refuses or shows yet; the measurement is PT-3a2's.
Run locally on PostgreSQL 16: the database suite.*
*Amended in PT-3a2 — the usage read measured on a large organization,
and its index (ADR-0199, migration 37; `docs/api-changes-pt-3a2.md`).
An opt-in database test seeds 10,000 Properties of 20 photos among
twenty smaller organizations and prints the read's plan and times.
Table reads dominated the photo part, so `media_assets_usage_idx`
holds every column the read takes from a photo and is built
`CONCURRENTLY`; through Prisma the settled read went from 239 to 288 ms
to 122 to 162 ms. The video part, now the larger, and any time bound
stay open in TODO. Run locally on PostgreSQL 16: the measurement with
and without the index, cold and warm, the migration checks and the
database suite.*
*Amended in PT-3b1 — the storage cap at the upload link and a failed
photo's retry (ADR-0200, no migration; `docs/api-changes-pt-3b1.md`).
Each is admitted in one READ COMMITTED transaction: the organization's
row `FOR NO KEY UPDATE`, the usage read, `admitsUpload`, the write. Past
the cap the answer is `VALIDATION_FAILED` with `details.reason`
`STORAGE_FULL` and no figure, audited as `asset.upload_refused` with
the reason, the Property and the declared size. A pending photo's retry
is never refused for space. The upload panel asks for links one at a
time. The race test's wait moved to `tests/integration/support/`; no
timer was added. Twenty links at once on the large organization all
wrote, the last after 3.1 s, under Prisma's defaults. Completing a
`FAILED` photo and the admission at `READY` are PT-3b2's. Run locally on
PostgreSQL 16: the database suite, the measurement, and the four
browser tests that upload, with the machine's Chrome for Testing 153.*
*Amended in PT-3b2 — a photo's completion against the storage cap
(ADR-0201, no migration; `docs/api-changes-pt-3b2.md`). Bytes larger
than the declared size are rejected before the first write and their
original deleted. A `FAILED` photo's completion is admitted under the
lock by its declared size, or its bytes where it has none, and refused
`STORAGE_FULL`, left `FAILED`, past the cap. The `READY` write is
admitted at the photo's final size, its own row left out of the sum; a
photo past the cap becomes `REJECTED` with no thumbnail key, its files
deleted, audited as `asset.rejected`. Photos no longer take usage past
the cap. Run locally on PostgreSQL 16: the database suite.*
*Amended in PT-3c — a member deletes a photo or a Property (ADR-0202,
no migration; `docs/api-changes-pt-3c.md`). Two routes,
`POST /api/assets/{id}/delete` and `POST /api/properties/{id}/delete`,
behind the origin check, with no rate limit (CTO call C19), expose the
existing domain deletions unchanged: `asset.delete` or
`property.delete`, Property-rooted reach, audited. The Property page
offers each photo, in any status, and the Property, behind a confirm
step and the permission. Deleted content stops counting; a deleted
Property's waiting video returns its Unit once. Four departures from
ADR-0052 Decision 17 wait on Owner call 1. Run locally on PostgreSQL
16: the database suite and the browser tests that upload or assign.*
*Amended in PT-3c2 — a Property's deletion in one transaction
(ADR-0202 Decision 5, no migration; `docs/api-changes-pt-3c2.md`). The
Property's status, its photos' deletion requests and its audit entry
commit together, so a failure writes none of them and a retry finishes
the deletion; members see the same outcome. Run locally on PostgreSQL
16: the database suite.*
*Amended in PT-4 — the 100% storage block on video start (ADR-0203, no
migration; `docs/api-changes-pt-4.md`). The start reads the plan, then
usage without a lock, and refuses at or above the plan's cap before
the Unit period is opened, so a refusal opens no period and reserves
nothing; it is audited once as `generation.start_refused`. The start
page says the storage is full; the offer is not audited. Admitted
videos continue (Q16). The start is still built with the test
provider's kit only. Run locally on PostgreSQL 16: the database
suite.*
*Amended in PT-5a — the storage usage figure on the Units page
(ADR-0204, no migration; `docs/api-changes-pt-5a.md`). An `OWNER`,
`ADMIN` or `BILLING` member, by role and never by a grant, sees
"Storage: 41.2 GB of 50 GB used (82%)": the uploads' usage read
without a lock, GB = 10^9, cut, never rounded up. Viewing writes and
audits nothing. The notices and the blocked upload control are
PT-5c's.*
*Amended in PT-5c — the storage notices and the blocked upload
control (ADR-0204 Decision 5, no ADR of its own, no migration;
`docs/api-changes-pt-5c.md`). The dashboard's organization cards and
the Property page show the 80% notice to an `OWNER` or `ADMIN`, by
role, and the 90% and Full notices to them and every member holding
`asset.upload`, read on each render with no figure. The upload panel
is disabled, for a member holding `asset.upload`, with the server's
own refusal when there is no plan or storage is full; the server
refuses on its own. Both launch gates are complete in code
(`docs/launch-gates-completion.md`); Owner calls 1 and 2 are due
before G3. Run locally on PostgreSQL 16: the browser tests, with the
machine's Chrome for Testing 153.*
*Amended in PT-9a1 — the ops command's arguments (ADR-0205, which
amends ADR-0066 Decision 1; no migration;
`docs/api-changes-pt-9a1.md`), the first PT-9 milestone.
`provision-subscription` refuses, with exit 2 and a fixed line that
never shows the value, an argument holding an address with a user or
password (looked for before anything reads the arguments), a control,
line-separator or bidirectional character in its free-text options,
and an organization id outside `[A-Za-z0-9_-]`. Node.js's own
argument messages, which quoted the input, are no longer printed.
Exit codes 3 and 4, the error codes and the start check are PT-9a2's;
the image is PT-9b's. No database code changed.*
*Amended in PT-9a2 — how the ops command's run ends (ADR-0205
Decisions 2 to 4, its "Built in PT-9a2"; no ADR of its own, no
migration; `docs/api-changes-pt-9a2.md`). A run that throws exits 3,
"not completed", naming only a code (`errorCode`, `.code`, a
letters-only class name or `UNKNOWN`), never a message, stack or host;
a refused environment exits 4, "not started", before any database
client is made: in production the five settings the web app refuses,
moved verbatim into `trustWideningProblems`, and always a missing
`DATABASE_URL`. A failed disconnect keeps the printed result's code
and adds one fixed line. The audit insert selects only `id`. The
image is PT-9b's.*
*Amended in PT-9b — the ops image (ADR-0206, which amends ADR-0066
Decision 2 as a recommendation for PT-10; no migration;
`docs/api-changes-pt-9b.md`). `apps/ops/Dockerfile` builds an image
whose entrypoint is `provision-subscription`, bundled by esbuild 0.28.1
(unminified), with the Prisma client's one folder, its generated
client and the OpenSSL 3 engine; no CLI, migrations, TypeScript,
`tsx` or app. A new `ops-image` job checks its files, runs it with no
network to exits 2, 2, 2, 4, 4 and 3, the last reaching `P1001` with
no stack or distinctive stand-in value printed, and scans it. Never
pushed. ADR-0206
Decision 4 records the run model PT-10 is to encode: arguments only,
run permission on the one job, column grants; who may run it (Q1) and
its retries and timeout (sent to the owner as Q9) are the owner's
and open. Measured locally on a near-identical build (the committed
Dockerfile is first built in CI): the files check and the six runs
pass, and against a local PostgreSQL 16, as its superuser, a first
run, a replay and a conflict exit 0, 0 and 1 (the CI proof, as a
narrowed role, is PT-9c1's). Now 10 checks.*
*Amended in PT-9c1 — production-mode provisions through the ops image
as a least-privilege role (ADR-0206 "Built in PT-9c1"; no ADR of its
own, no migration; `docs/api-changes-pt-9c1.md`). One grants file,
`infra/database/provision-subscription-grants.sql`, holds ADR-0206
Decision 4's table, makes no role and holds no credential; CI applies
it now and PT-10 is to. `production-mode` builds the ops image too,
makes a role of the run alone after the migrations, its random
password masked and listed, and the browser spec gives its plan
through the image as that role, by one pinned argument list: exit 0
written, exit 0 replayed and exit 1 refused, each output checked for
every listed value. A missing grant fails CI. Measured locally on
PostgreSQL 16 through the command's development path: the same three
outcomes as such a role, and each table privilege, revoked alone,
exit 3. The image's own run against a database is first seen in CI.
Still 10 checks.*
*Amended in PT-9c2 — the operator procedure for provisioning a plan,
and the owner's answers of 2026-12-02 (ADR-0207; no migration, no
code; `docs/api-changes-pt-9c2.md`). ADR-0207 records the owner's
answers, all as recommended, to Owner calls 1 and 2 of the launch
gates and to PT-9's Q1 to Q9: deletion launches with PT-3c's four
departures, and the trash lifecycle is not a launch gate; a
review-rejected photo keeps its files, as built; a `FAILED` photo's
original is to be deleted (PT-2d); the owner and at most one delegate
run the ops job, standing; Enterprise is recorded from ¥1 (PT-9d1,
PT-9d2) and shown at its agreed amount (PT-9d3); the purchase page is
to close in production until generation exists (PT-9e); retries 0
and 300 seconds. `docs/operator-procedures.md` is the target
procedure, not in force until PT-10 and G1 provide the job;
`docs/local-setup.md` gains section 9, the ops image against the
development database. Still 10 checks.*
*Amended in PT-9d1 — the Enterprise agreed monthly amount is recorded
when the plan is provisioned (ADR-0208, which amends ADR-0066
Decision 1's options and builds ADR-0093 Decision 2 for provisioning;
migration 38; `docs/api-changes-pt-9d1.md`).
`organization_subscriptions` gains `agreedMonthlyAmountYenExTax`, with
CHECKs for Enterprise only and not negative. `provision-subscription`
requires `--monthly-amount-yen` for `--plan enterprise` and refuses it
for the other plans, with fixed lines that never show the value; the
domain's `provisionRefusal` holds the same rule and the ¥1 lowest
amount (ADR-0207, Q2(b)) for every caller. The amount is compared on
replay, audited and stated in the receipt. The grants, the ops image
and CI are unchanged. Counting it (PT-9d2) and the Units page (PT-9d3)
are next. Still 10 checks.*
*Amended in PT-9d2 — the revenue reader counts the Enterprise agreed
monthly amount (ADR-0208, "Built in PT-9d2"; no migration, no ADR;
`docs/api-changes-pt-9d2.md`). An Enterprise cycle's revenue is its
recorded amount plus its non-cancelled Unit purchases; with no amount
it stays unknown and the Cost Safety Guard keeps pausing. Standard and
Premium are unchanged. The guard stays dormant (ADR-0054 Decision 7).
The Units page (PT-9d3) is next. Still 10 checks.*
*Amended in PT-9d3 — the Units page shows an Enterprise organization
its agreed monthly amount (ADR-0209, which builds ADR-0207 Q2(c); no
migration; `docs/api-changes-pt-9d3.md`). The price line keeps its
wording and its readers, holders of `unit.view` and `billing.view`;
an Enterprise plan with a recorded amount shows that amount in place
of the ¥298,000 list price, and one with none keeps the list price (a
CTO default, in `TODO.md`). Standard and Premium are unchanged. Still
10 checks.*
*Amended in PT-9e — additional Unit purchases are closed in production
until generation is activated (ADR-0210, which builds ADR-0207 Q7; no
migration; `docs/api-changes-pt-9e.md`). Where the configured or the
ambient `NODE_ENV` is `production`, one of the rules the test
provider's route is refused by, the purchase service offers nothing
and refuses every approval of a `billing.manage` holder, audited as
`SALES_CLOSED`, before any purchase is read by its key or anything
but its audit entry is written; others are refused as before. The
buy page and the Units page say "Additional Units are not sold yet."
with no form or link. No setting or break-glass reopens it: a later
PR does, with the owner's yes once A6 is authorized.
`production-mode` checks it. Still 10 checks.*
*Amended in PT-2d — a photo whose image processing fails has its
original deleted (ADR-0211, which builds ADR-0207's Owner call 2(b); no
migration; `docs/api-changes-pt-2d.md`). Once a completion writes
`FAILED` because the image processor failed, `original.bin` is
deleted, as an upload's refusal deletes one; a failed delete still
returns the photo, logs `ORIGINAL_NOT_DELETED` with the asset's id
and is audited `originalDeleted: false`. After a scanner outage the
original is kept. Neither counts. Such a photo is not completed again:
the answer's `sendAgain` sends the panel's Retry through a new link
with the kept file. Run locally on PostgreSQL 16: the database suite.
Still 10 checks.*
*Amended in PT-10a1 — pinned OpenTofu and Google provider, offline
infrastructure check and preflight (ADR-0212; no migration, no
application code; `docs/api-changes-pt-10a1.md`). `infra/tofu/` pins
OpenTofu 1.13.11 and `registry.opentofu.org/hashicorp/google` 8.12.0
by checksum and lock-file hashes, has no backend, enables ten Google
APIs in code and plans on fake inputs. `infra/policy/preflight.ts`
refuses a second provider, a module, a backend, an override file or
OpenTofu code outside `infra/tofu/` before the provider is fetched. The
new `infrastructure` job plans with no network and no credential;
its 20-minute limit is the owner's answer to PT-10 Q1. Measured locally:
the root and a throwaway probe of every resource type PT-10 plans,
32 types, plan with no network (C-4). Nothing is applied before G1.
The four runtime images no longer carry npm, npx or corepack, whose
base copy of `cross-spawn` turned the scans red (GHSA-ghv9-86vm-4v8m,
ADR-0213). Now 11 checks.*
*Amended in PT-10a2 — the infrastructure policy engine core (ADR-0214;
no migration, no application code; `docs/api-changes-pt-10a2.md`).
`infra/policy/check-plan.ts` reads the offline plan and refuses, by
rule id, an unlisted type, a scheduler or trigger, another provider, a
module, a provisioner or an API other than the ten listed (P1); an
input other than the fixed five, a default or a fixture value other
than its fake one (P12); and a location not written as `var.region`
alone, read by the preflight in the text, or planned outside the
region (P13).
A negative fragment, a paused scheduler job, is planned in CI and must
be refused by P1 alone. Measured locally with the pinned tool and
provider, offline. Still 11 checks.*
*Amended in PT-10a3 — the approved-values list and P7 (ADR-0214,
"Built in PT-10a3"; no migration, no application code;
`docs/api-changes-pt-10a3.md`). `infra/approved-values.json` exists,
empty; P7 refuses a written or planned time field with no entry, a
value not written as listed, an absent value written, a stale or
uncited entry and a `timeouts` block, and fails until every
time-like field of the provider's schema is classified; P1 refuses an
API turned off on destroy; the preflight reads disguised location
keys. A second fragment must be refused by P7 alone. Still 11
checks.*
*Amended in PT-10a4 — the network, the private bucket and the image
registry (ADR-0215; no migration, no application code;
`docs/api-changes-pt-10a4.md`). `infra/tofu/` plans a subnet, one
bucket and one Docker repository in the region, and a global VPC and
reserved range peered for Cloud SQL's private IP. P5 refuses a second bucket,
one not private, one an apply could destroy and any public member.
The owner's answers to PT-10 Q2 are on the list: soft delete 7 days,
no versioning, no lifecycle rule, no retention, no registry cleanup.
The preflight refuses a `dynamic` block, which the plan does not
show. Measured locally, offline. Still 11 checks.*
*Amended in PT-10a5 — the secret containers, the accounts and the
bucket role (ADR-0215, "Built in PT-10a5"; no migration, no
application code; `docs/api-changes-pt-10a5.md`). `infra/tofu/` plans
nine secret containers with no value, three accounts with no key and
no project role, a custom role giving the web account the bucket's
objects alone, each account's secrets, and the default accounts
deprivileged. P2 refuses a secret value, key or leak; P6 refuses any
account, role or binding not listed. The owner's V28 is on the list:
no expiry, no delayed destroy. Measured locally, offline. Still 11
checks.*
*Amended in PT-10a6 — Cloud SQL, private and undeletable, and the
`TEMPORARY` revoke (ADR-0216; no migration, no application code;
`docs/api-changes-pt-10a6.md`). `infra/tofu/` plans one PostgreSQL 16
Enterprise instance with private IP only, encrypted connections only,
both deletion guards on and no Query Insights, and its one database,
neither deletable by an apply; tier, availability and disk size are
inputs. P15 refuses anything else. The owner's Q3 values are on the
list: daily backups at 18:00 UTC, 7 kept, point-in-time recovery for
7 days, a final backup kept 30 days, backups kept on deletion,
maintenance on Sunday at 18:00 UTC on the stable track, no deny period
and no database time limits. `production-mode` revokes `TEMPORARY`
from `PUBLIC` before the ops command runs. P6 refuses a custom role
not at `GA`. Measured locally, offline. Still 11 checks.*
*Amended in PT-10a7 — the 7-year record, app logs in the region, no
token URL kept, and the break-glass audit (ADR-0217; no migration, no
application code; `docs/api-changes-pt-10a7.md`). `infra/tofu/` plans
a log bucket kept 7 years and unlocked, with a sink keeping the
migrate and ops jobs' entries and the Data Access audit entries of
Secret Manager and Cloud SQL; pgaudit on, recording nothing until G1
sets it on the break-glass role; a view of the jobs' entries for the
runners, wider than planned and open for the CTO; Cloud Run's logs
kept 30 days in a regional bucket and dropped from `_Default`, Cloud
SQL's own logs still there; and no request log whose address holds a
token kept anywhere. P16 refuses anything else, P6 any other audit
config, and P7 now reads a database flag by its name. The owner's Q4
and Q5(b) values are on the list. Measured locally, offline. Still 11
checks.*
*Amended in PT-10a8 — our ClamAV image and the twelfth check
(ADR-0218; no migration, no application code;
`docs/api-changes-pt-10a8.md`). `infra/clamav/` builds CI's ClamAV
pin with our `clamd.conf`: loopback, the size floors, a file too
large to scan fully failing as a retryable scan failure, no `User` or
`LogFile` line, run as the image's clamav user through its
unprivileged entrypoint, with no signature download. What the digest
ships was read on it first and matched the PT-10 decisions. The new
`clamav-image` job proves, with no network, the configuration clamd
reads, EICAR found and 30 MiB passed, then scans the image. P9 holds
the file's settings and P7 the owner's Q8 values. Now 12 checks.*
*Amended in PT-10a9 — `production-mode` on our ClamAV image (ADR-0218
"Built in PT-10a9"; no migration, no application code;
`docs/api-changes-pt-10a9.md`). The job builds our image and runs
clamd in the web container's network namespace, so the web app scans
on `127.0.0.1:3310`, as the sidecar's web container will; the
official image's stand-in leaves it. The browser's uploads, EICAR
among them, pass through our clamd. The image guard's three stand-in
rules hold the new steps word for word. No new time value. Still 12
checks.*
*Amended in PT-10a10 — the web service with its ClamAV sidecar,
behind `workloads` (ADR-0219; no migration, no application code;
`docs/api-changes-pt-10a10.md`). The code plans `vtv-web` as the web
account. The web image's own entrypoint runs, with exactly
`web-env.json`'s names, and each secret comes by reference at a
version number. Our ClamAV image runs beside it on loopback, and the
web container waits for it. P3, P9's plan half, P10 and P14 hold them,
and the owner's V1 to V6 are listed. Its ingress blocks direct
internet requests; no load balancer or invoker grant exists before
PT-10a11. Still 12 checks.*
*Amended in PT-10a11 — the load balancer: one global entrance, HTTPS
only, the `run.app` address off (ADR-0219, "Built in PT-10a11"; no
migration, no application code; `docs/api-changes-pt-10a11.md`). With
`workloads` on, the code plans a global external Application Load
Balancer, the owner's Q5(a): a serverless NEG in the region, HTTPS on
443 with a Google-managed certificate and a `MODERN` policy, port 80
only redirecting, no CDN, no backend bucket, logging off. The
service's `run.app` address and invoker check are off. P4 holds it,
P13 admits its global types alone, and the owner's Q9 values are
listed. DNS and the certificate are G1's. Still 12 checks.*
*Amended in PT-10a12 — the migrate and ops jobs, each as its own
account, images from the project's registry (ADR-0220; no migration,
no application code; `docs/api-changes-pt-10a12.md`). With `workloads`
on, the code plans `vtv-migrate-job` and `vtv-ops-job`, each one task
as its own account with `DATABASE_URL` alone, from its own secret, and
no stored command or arguments; no apply starts a run. P11 holds every
image to a digest in the project's own registry, and the owner's V12
to V15 are listed. CI also plans the fixture with `workloads` off. Who
may run the ops job is PT-10a12b's. Still 12 checks.*
*Amended in PT-10a12b — the ops runners: run the ops job only, read
only its own 7-year record (ADR-0220, "Built in PT-10a12b"; no
migration, no application code; `docs/api-changes-pt-10a12b.md`). The
runner role `vtvOpsRunner` holds C-16's six permissions and, with
`workloads` on, is bound to each of `var.ops_runners` on the ops job
alone; each runner reads the view `vtv-ops` alone, now on the ops
job's own bucket `vtv-ops-records`, kept 2557 days. P8 holds a check
per line of ADR-0206 Decision 4, P6 the two bindings and P16 two
record buckets. Still 12 checks.*
*Amended in PT-10a13 — the release procedure, the bootstrap order and
the G1 check list, targets not in force until G1 (no ADR, no
migration, no code; `docs/api-changes-pt-10a13.md`). PT-10's
infrastructure code, PT-10a1 to PT-10a12b, is complete.
`docs/release-procedure.md` gives the order of a release and of the
first one, `docs/g1-check-list.md` what G1 proves, and
`docs/operator-procedures.md` the ops job on Cloud Run. G1 (applying,
credentials, external accounts) needs the owner's yes (A2). Still 12
checks.*
*Amended in PT-10a14 — the engine's real-plan mode (ADR-0221, no
migration; `docs/api-changes-pt-10a14.md`). `check-plan.ts` with a
third argument `--real` checks a plan of real inputs: P12 refuses any
fake value or shape of CI's fixture instead of requiring it, and every
other rule reads the plan as CI's. CI's mode is unchanged. What a plan
of resources that already exist still meets, and the bootstrap's image
inputs, are G1-09's and the CTO's. Still 12 checks.*
*Amended in PT-10b1 — two upload log lines for alerting (ADR-0222, no
migration; `docs/api-changes-pt-10b1.md`). The upload's completion
writes one `WARNING` line of the component `assets` with `code` and
`assetId` alone: `MALWARE_FOUND` when the scan answers `INFECTED`,
`IMAGE_NOT_PROCESSED` when the image library fails. A logger that
throws changes nothing stored. No metric or alert counts them before
PT-10b4 to PT-10b8. The production-mode job's log report requires the
one `MALWARE_FOUND` line its browser test causes. Still 12 checks.*
*Amended in PT-10b2 — the three monitoring types allowed and
classified, the Monitoring API enabled (ADR-0223, no migration;
`docs/api-changes-pt-10b2.md`). The policy engine admits the alert
policy, the log-based metric and the notification channel and
refuses every other monitoring type, an uptime check and a snooze
included, as not listed. `monitoring.googleapis.com` is the eleventh
API. P7 classifies every time-like field of the three types, each
alert threshold, window and severity the owner's. No monitoring
resource is declared; the triggers, P2's `sensitive_labels` and P13's
text moved to PT-10b3 at the row's seam, and P17 is PT-10b3 to
PT-10b5's. Still 12 checks.*
*Amended in PT-10b3 — alert recipients as an input and email
notification channels (ADR-0223, "Built in PT-10b3", no migration;
`docs/api-changes-pt-10b3.md`). The input `alert_recipients`, two fake
addresses in CI, and one email channel per recipient with `workloads`
on, none off. P17.1 holds the channels to email from the input alone,
by `count`, with their texts as listed, and in `--real` mode refuses a
recipient under a reserved or local name. An uptime check and a snooze
are refused as triggers, P2 refuses `sensitive_labels`, and P13's text
names the three types global. Two fragments; still 12 checks.*
*Amended in PT-10b4 — six log-based counters for the upload path and
email (ADR-0223, "Built in PT-10b4", no migration;
`docs/api-changes-pt-10b4.md`). M1 to M6 with `workloads` on, none
off, project-scoped `DELTA` `INT64` counts labelled by `code` or
`route` alone, each filter naming the service, severity and component.
P17.2 and P17.3 hold them as listed; a test finds each counter's line
in the app's code and holds M1's and M6's codes classified as outage
or content. No alert yet; still 12 checks.*
*Amended in PT-10b5 — the engine's checks of alert policies, P17.4 to
P17.6, on fixture policies alone (ADR-0223, "Built in PT-10b5", no
migration; `docs/api-changes-pt-10b5.md`). A policy not listed, a
log-match or other condition, a second form of the channel reference,
a text not listed and a value outside the Google limits P17.5 holds
fail before any apply, and each policy must name a runbook heading.
No policy is declared or listed; one fragment, nine in all; still 12
checks.*
*Amended in PT-11a1 — the first-deployment check suite's frame
(ADR-0225, no migration; `docs/api-changes-pt-11a1.md`): in
`apps/ops`, a gate that is off unless `FIRST_DEPLOYMENT_CHECK_TARGET`
names `emulator` or `google`, and refuses `google` outside the Cloud
Run job `vtv-checks-job`, in CI, outside production, with a
trust-widening setting or any argument, before anything is sent; a
report of listed facts alone and a one-line crash; the run's own keys
under `g1-checks/<run>/`; and a probe subpath with `reasonOf412`
alone. It holds no check, and nothing runs it; still 12 checks.*
*Amended in PT-11b1 — Prisma's TLS behaviour measured (ADR-0226, no
migration, no API change): the `database` job starts two PostgreSQL
servers of its own image that take TLS alone and pins what Prisma
5.22.0 verifies. With `sslaccept=strict` it checks the chain and the
dialled name or address against the certificate, refusing one that
names no host when dialled by `127.0.0.1` or by `localhost`; without
it, nothing. `require` did not fall back to plain text in the three
forms measured. Of `sslaccept`, `sslmode` and `sslcert` given twice it
reads the last; it does not read the key names `SSLMODE` and
`SSLACCEPT`. So PT-11b6 waits on the owner's Q2; still 12 checks.*
*Amended in PT-11b7 — a ClamAV outage in `production-mode` (no ADR,
no migration, no API change): after the browser step, a step stops
our clamd, asserts readiness still `200` (it asks the database and
the storage, never clamd) and the scan port refused, and runs the
`@scanner-down` test of `scanner-outage.spec.ts`, which asserts that
the photo sent fails "Malware scan could not be completed", is never
shown ready, keeps its original, holds no place on the Property page,
and gets no signed link. clamd is started again under its first
start's wait, read from the restart on; the `@scanner-back` test
re-checks the photo through the completion route, as the panel does,
and asserts it ready. Both load the browser's signed-in state; the
default run excludes both tags. The log report requires the scan's
`ECONNREFUSED` warning once. CI's run of this PR is the steps' first;
still 12 checks.*
*Amended in PT-11a2 — the first storage checks on the emulator (no
ADR, no migration; `docs/api-changes-pt-11a2.md`): CL0 counts the
objects earlier runs left under `g1-checks/`; LP3 reads and LP4
deletes a key never written; PT1 writes a key create-only twice and
reads the second's `412` reason and the bytes kept; PT2 writes,
deletes and writes again; WF1 races eight first-wins writes from
files, passing with one stored and every other already stored or
ended by one of `report.ts`'s eight transport codes; CL1 deletes the
run's own objects and lists the prefix empty.
`first-deployment.gcs.test.ts` asserts each line on the emulator;
besides it only `checks.test.ts` runs them, four on an in-memory
store; still 12 checks.*
*Amended in PT-11a3 — ADR-0161's gate on the emulator, first part (no
ADR, no migration; `docs/api-changes-pt-11a3.md`): before CL1, RP1
sends two uploads on one key through the staging sink's client, each
first 256 KiB part sent before either is completed, RP1b completes one
after a create-only write stored its key, and RP2 starts a session on
a stored key. RP1 and RP1b send the client's cancel to each upload
they hold, and CL1 first sends one cancel to each session the probe
holds; on the emulator a cancel is answered `499` and cancels nothing
(ADR-0161). The session rule is one function of the adapter's, used
by the probe. On the emulator RP1 and RP1b pass, and
`first-deployment.gcs.test.ts` asserts each line in CI's `storage`
job. RP3 to RP6b are PT-11a3b's, and WF2 and WF3 move to PT-11a3b by
the CTO's order at the named seam; still 12 checks.*
*Amended in PT-11a3b — the resumable steps on the emulator (no ADR,
no migration; `docs/api-changes-pt-11a3b.md`): after RP2, on sessions
the probe opens, RP3 sends a last chunk with a wrong MD5, RP4 a status
query, RP5 a 1,000-byte middle chunk, RP6 a cancel and a later chunk,
and RP6b a cancel after a last chunk refused `412`. The probe gains
`sendLastWithWrongMd5`, `queryStatus` and `cancel`. On the emulator RP3
to RP6 are `not-measurable` and RP6b `observed`, as
`first-deployment.gcs.test.ts` asserts; CI's `storage` job runs it.
Their rules are G1's. WF2 and WF3 move to PT-11a3c at this PR's named seam;
still 12 checks.*
*Amended in PT-11a3c — racing writes on the emulator (no ADR, no
migration; `docs/api-changes-pt-11a3c.md`): after WF1, WF2 sends a
create-only write with a wrong MD5 and WF3 an 8 MiB create-only write
to a stored key, recording whether its answer came before its whole
body was read. The probe gains `putWithWrongMd5` and `whenRefused`. On
the emulator WF2 is `not-measurable` and WF3 `observed`, as
`first-deployment.gcs.test.ts` asserts; CI's `storage` job runs it.
WF2's rule is G1's. The list holds seventeen; CI still runs 12
checks.*
*Amended in PT-11a4 — streamed reads and least privilege on the
emulator (no ADR, no migration; `docs/api-changes-pt-11a4.md`): after
CL0, LP1 tests the bucket's permissions from Google's list of 64 and
LP2 reads the bucket's metadata; after RP6b, SR1 reads a generation
written over, SR2 writes over and then deletes an object while the
adapter's read streams it, SR3 counts the keys the size question names,
and SR4 reads a range. The probe gains `testPermissions`,
`bucketMetadata`, `fieldsOf` and `readPinned`. On the emulator LP1, LP2
and SR3 are `not-measurable`, SR1 and SR2 pass and SR4 is `observed`,
as `first-deployment.gcs.test.ts` asserts; CI's `storage` job runs it.
LP1's and LP2's rules are G1's. TK1 to TK4 move to PT-11a4b at this
PR's named seam. The list holds twenty-three; CI still runs 12
checks.*
*Amended in PT-11a4b — the token checks on the emulator (no ADR, no
migration; `docs/api-changes-pt-11a4b.md`): after SR4, TK1 sends a
list with the token and reads whether the account is `vtv-web-run`
(never its email), TK2 observes the seconds left on the token the
metadata server hands back (not its full lifetime) and its scopes as
words, TK3 counts the resolver's search names and its `ndots`, and
TK4 is `not-run`. `access-token.ts` gains the token's facts and the
account's name, asked by the probe on Google's origin alone; the
metadata stand-in answers the email path. On the emulator TK1 and TK2
are `not-measurable`, TK3 `observed` and TK4 `not-run`, as
`first-deployment.gcs.test.ts` asserts. The list holds twenty-seven;
CI still runs 12 checks.*
*Amended in PT-11a5 — the check image and its CI job (ADR-0227; no
migration; `docs/api-changes-pt-11a5.md`): `apps/ops/checks.Dockerfile`
bundles the first-deployment checks whole behind the entry
`first-deployment-checks.ts`, `NODE_ENV` alone in `ENV`, user 1000, no
default arguments, no Prisma. The new `checks-image` job checks its
user, entrypoint, environment names and files, admits five Google
names in the bundle (S2), refuses Secret Manager and Prisma, runs six
unsafe starts with no network, each refused by its one line, and scans
the image. Nothing is pushed. Now 13 checks.*
*Amended in PT-11a6 — the check image runs in `production-mode` (no
ADR, no migration; `docs/api-changes-pt-11a6.md`): the job builds the
check image and runs it once on `rd11-int` as at G1, target `google`
with the check job's names as stand-ins, the web app's three flags and
`--tmpfs /tmp`, over TLS to the emulator named as Google's store and
with the metadata stand-in's token. It asserts the exact table
(`tests/production/check-image-outcomes.txt`), F1's four fails and
LP1's (the same lack of IAM) expected, and exit 1; no listed value on
either stream; the stand-in was asked for the token and the email,
and was sent no credential. A
test holds `FIRST_DEPLOYMENT_CHECK_TARGET` to the places C-7 allows.
CI's run is the step's first whole run. Still 13 checks.*
*Amended in PT-11b2 — `production-mode` talks to its database over TLS
(no ADR, no migration; `docs/api-changes-pt-11b2.md`): the database
takes TLS alone over TCP by a leaf naming `db.rd11.test`, its key its
user's alone, the image's socket line kept; the web app, the migration
image and the ops role connect with `sslmode=require`,
`sslaccept=strict` and `sslcert` naming this run's authority, mounted
read-only. A plain connection is refused; `pg_stat_ssl` and the
server's log show each role's connections encrypted; against a server
of an unrelated authority by the same name each image refuses it with
P1011; the database outage still recovers, over TLS. Still 13 checks.*
*Amended in PT-11b3 — production refuses a database address that does
not verify (no ADR, no migration; `docs/api-changes-pt-11b3.md`): in
production the web app, the worker and the ops command refuse an
address without `sslmode=require`, `sslaccept=strict` and `sslcert`
naming an absolute path, or with any of the five TLS keys repeated or
spelt another way, naming the condition and never the address (C-10).
`check-database-address` applies the rule offline to an address on
standard input and prints `ok` or `refused`. `web-image`'s and
`ops-image`'s stand-in addresses hold the three parameters; `ops-image`
refuses one without them. Still 13 checks.*
*Amended in PT-11b4 — the database CA's secret container and its
readers (ADR-0228, no migration; `docs/api-changes-pt-11b4.md`):
`infra/tofu/` plans a tenth secret container, `database-server-ca`,
with no version, and each of the web, migrate and ops accounts reads
it by the secret accessor role alone. P2 lists ten containers; P6
refuses a reader missing or any wider role on it; P8 lets the ops
account read it beside its own secret; `secret_versions` takes its
version's number as a new key, which P12 requires. The volume and
mount are PT-11b5's, the CA mode PT-11b6's. CI's offline plan is the
first of them. Still 13 checks.*
*Amended in PT-11b5 — the database CA's read-only secret volume and
mount (ADR-0228, no new ADR, no migration;
`docs/api-changes-pt-11b5.md`): the web service and the migrate and
ops jobs each mount `database-server-ca` read-only at
`/database-server-ca`, one file `server-ca.pem` at the version's
number from `secret_versions`, never `latest`, mode 0444. P3 admits
that one volume and mount on those three and refuses any other: a
wider mode, a second item or volume, a `sub_path`, the bucket. No
negative fragment can express them, so the policy suite holds each.
The CA mode is PT-11b6's. Still 13 checks.*
*Amended in PT-11b6 — the database server's CA mode, Google's shared
CA (ADR-0229, no migration; `docs/api-changes-pt-11b6.md`): the owner
answered Q2 on 2026-12-07, so the instance writes `server_ca_mode =
"GOOGLE_MANAGED_CAS_CA"`, whose server certificate names the
instance's DNS name (inferred), not left to a default. P15 requires it
written and planned and refuses a CA pool; the policy suite holds
each case, as no fragment can change the instance. The private DNS
name is PT-11b6b's, and the CA's expiry (yearly, inferred) read at
each release PT-11b8's, with no timer. Still 13 checks.*
*Amended in PT-11b6b — the database's private DNS name (no ADR, no
migration; `docs/api-changes-pt-11b6b.md`): one private Cloud DNS
zone, seen from the one network alone and named from the instance's
`sql-psa.goog.` name, and one `A` record in it holding the instance's
private IP, both with the instance whatever `workloads` is; Cloud DNS
is the twelfth API. P15 holds the two, P13's text names them global,
and P7 lists the record's TTL as the owner's, none written (TODO,
"Open in PT-11b6b"). Two fragments, `public-dns-zone` and
`second-dns-record`. The addresses dialling the name are PT-11b8's.
Still 13 checks.*
*Amended in PT-11a7 — the check job as code (ADR-0230, no migration;
`docs/api-changes-pt-11a7.md`): `infra/tofu/jobs.tf` declares
`vtv-checks-job`, planned only with `workloads` and the new input
`first_deployment_checks` both on, the latter refused outside staging
by its own `validation`; it runs the new input `checks_image` with its
own entrypoint, as the web account, with the switch and the bucket's
name alone, no `vpc_access`, secret or volume, one task,
`deletion_protection = false` (the engine passes the plan removing it,
its delete alone with the input off, ADR-0230 Decision 5), and the
owner's Q3 answer, V44 and V45. P1, the jobs' shape and P14 read it
from `jobs.json`. The pinned
OpenTofu planned it offline, with no network. P11's zeros, P12 under
`--real` and the job's other refused shapes are PT-11a8's. Still 13
checks.*
*Amended in PT-11a8 — the check job's engine rules (no ADR, no
migration; `docs/api-changes-pt-11a8.md`): P1 refuses `vpc_access` on
the check job, written or planned. Under `--real`, P12 refuses
`first_deployment_checks` on outside staging, `workloads` on or off,
as the input's own validation does, and admits `checks_image`'s digest
of zeros while the job is not planned, `workloads` or that input
planned off; every other image input's rule is ADR-0221's, unchanged.
Its cases are the policy suite's: no fragment can add them. The pinned
OpenTofu planned staging and production offline, the input on and
off, and the job's removal. Still 13 checks.*
*Amended in PT-12a1 — upload lifecycle writes check the row's time
stamp (ADR-0231, no migration; `docs/api-changes-pt-12a1.md`): every
write of the upload path matches the row's `updatedAt`, passed as its
own argument, as well as its status, in PostgreSQL and in the
in-memory twin, so a request still running on an old snapshot loses
once its photo has been tried again, and an infected new upload is
still quarantined and its original deleted. Nothing abandons a row
yet: that is PT-12a2's, and the owner's age and states too.
Still 13 checks.*
*Amended in PT-12a2 — uploads left unfinished are ended on the next
upload request (ADR-0232, no migration;
`docs/api-changes-pt-12a2.md`): an upload link, completion or retry
first ends the organization's photos left `PENDING_UPLOAD`,
`UPLOADED` or `SCANNING` for more than `UPLOAD_ABANDONED_AFTER_SECONDS`
(the owner's 15 minutes) as `FAILED`, any original kept, "Upload did
not finish" for a pending one (the owner's Q2), with one `asset.failed`
entry each in the same transaction; no page view writes it and nothing
runs on its own. PT-12a4 is folded in. Its database tests are PT-12a3's.
Still 13 checks.*
*Amended in PT-12a3 — database and route tests for ending uploads left
unfinished (no ADR, no migration): PT-12a2's statement holds against
PostgreSQL in a UTC and an `Asia/Tokyo` session and with two calls at
once; POST Complete on a stale `SCANNING` photo scans its kept original
again; a render of the Property page ends nothing. A page view, the
Units figure and the video start still count a stuck photo until the
next upload request (`TODO.md`, "Open in PT-12a3"). Still 13 checks.*
*Amended in PT-12b1 — replacing recovery codes is limited per account
(ADR-0233, no migration; `docs/api-changes-pt-12b1.md`): the product
owner's Q3 of 2026-12-09 sets 5 per 15 minutes, sign-in's value, on a
policy of its own, counted after the origin, the sign-in and the MFA
key and before the codes are replaced; the sixth answers 429, "Too
many recovery code changes.", and a limiter that fails answers the
route's own 500. Compose and invitation cancel are PT-12b1b's and
PT-12b2's, under the same ADR. Still 13 checks.*
*Amended in PT-12b1b — composing a storyboard is limited per account
(ADR-0233, no migration; `docs/api-changes-pt-12b1b.md`): the product
owner's Q3 of 2026-12-09 sets 30 per hour, a video start's value, on a
policy of its own, counted after the origin, the sign-in and the body
and before the service; a request past the limit answers 429, "Too
many storyboard requests.", which the compose panel shows as it is,
and a limiter that fails answers the route's own 500. Invitation
cancel is PT-12b2's. Still 13 checks.*
*Amended in PT-12b2 — cancelling an invitation is limited per account
(ADR-0233, no migration; `docs/api-changes-pt-12b2.md`): the product
owner's Q3 of 2026-12-09 sets 50 per day, sending one's value, on a
policy of its own, counted after the origin and the sign-in and before
the membership service; a request past the limit returns to the members
page, "Too many invitation cancellations. Try again in …", and a
limiter that fails answers its existing `cancel-failed`, cancelling
nothing. PT-12b is complete: all three actions ADR-0233 names are
limited. Still 13 checks.*
*Amended in PT-13a1 — one email send has a deadline of 30 seconds
(ADR-0234, no migration; `docs/api-changes-pt-13a1.md`): the product
owner's yes to Q4 of 2026-12-09 lets the SMTP sender end each send that
has not been accepted within 30 seconds, from the call through the
server's answer to the email, by a timer in our code that the scheduler
guard names as its second exception; the send fails as any failed send
does, with the code `SMTP_SEND_DEADLINE`, and nothing is tried again.
The library's own limits are unchanged. Still 13 checks.*
*Amended in PT-13b1 — the first storage token is asked again on 429 and
503 (ADR-0235, no migration; `docs/api-changes-pt-13b1.md`): the product
owner's yes to Q5 of 2026-12-09 lets a request with no usable token ask
the metadata server again up to 3 times when it answers busy, after
gaxios's own waits, which an option the scheduler guard names turns on;
a renewal while the held token lasts, the probe and every store request
are still asked once. Still 13 checks.*
*Amended in PT-13c1 — the password reset's answer timing is kept as it
is (ADR-0236, no migration, no code; `docs/api-changes-pt-13c1.md`):
the product owner's answer A to Q6 of 2026-12-09 keeps the reset's one
answer and its timing, and accepts that its delay tells whether an
active account uses an address, as sign-up's answer already does. Still
13 checks.*
*Amended in PT-14a1 — the worker's environment schema and start check
(ADR-0237, no migration; `docs/api-changes-pt-14a1.md`): the worker
gets its own schema, without the web app's secrets, and a start check
that refuses a production start, with one line of closed codes and
setting names and exit code 4, until a route exists. Nothing calls it
yet. Still 13 checks.*
*Amended in PT-14a2 — the worker starts on its start check (no ADR, no
migration; `docs/api-changes-pt-14a2.md`): `main.ts` takes one word,
`pass`, and runs the start check, which refuses every production start
with exit code 4; no word or any other word is refused with exit code
2. The Phase 0 bootstrap and its provider self-check, `index.ts` and
the worker's `dev` and `start` scripts are gone; developers run the
development pipeline. The image is unchanged. Still 13 checks.*
*Amended in PT-14b1 — the worker's store (ADR-0238, no migration;
`docs/api-changes-pt-14b1.md`): `createWorkerStore` builds Google's
views at Google's origin, and nothing else, only where a bucket is set,
no endpoint is, and both `NODE_ENV` values say production. They sign
with a random secret of their own, so the web app refuses their links.
Nothing calls it yet. Still 13 checks.*
*Amended in PT-14a3 — the production worker's assembly (ADR-0239, no
migration; `docs/api-changes-pt-14a3.md`): `assembleProductionWorker`
builds maintenance, K, L, media validation, F, I, J and G on one
worker store, with FFmpeg and its probe by absolute path, and every
value its runners are built with given, with no default. It builds
nothing of a route and runs nothing; nothing calls it yet. Each step's
guard admits it for its constructors by name; the reconciliation and
production folder guards follow in PT-14a3b. Still 13 checks.*
*Amended in PT-14a3b — the worker's two guards (ADR-0240, no
migration; `docs/api-changes-pt-14a3b.md`): reconciliation
maintenance and its two services are built by the two assemblies
alone, which run none of it, and the production folder is listed
exactly, loads nothing of a provider, the development pipeline or a
test kit, and is imported by `main.ts` alone. Tests only. Still 13
checks.*
*Amended in PT-14b2 — the reconciliation policy and pass-size settings
(ADR-0241, no migration; `docs/api-changes-pt-14b2.md`):
`RECONCILIATION_WINDOW_MS`, `STALE_SUBMITTING_AFTER_MS` and
`WORKER_PASS_ITEMS` are required in production, with no default, read
from decimal digits alone, and checked at start by the domain's policy
validator and by the smallest of the eight steps' ceilings. No value
is written; the owner's are set where the job is declared. Still 13
checks.*
*Amended in PT-14b3 — the six lease and retry settings (ADR-0242, no
migration; `docs/api-changes-pt-14b3.md`): a lease and a retry delay
each for media validation, composition and the final validation are
required in production, with no default, read from decimal digits
alone, and checked at start by each runner's own validator; the start
check hands them on in the shape the assembly takes. No value is
written; the owner's answer to Q2 is set where the job is declared.
Still 13 checks.*
*Amended in PT-16a — the work-defects table (ADR-0243, migration 39;
`docs/api-changes-pt-16a.md`): `work_defects` keeps the organization,
step, subject, family and closed code of a defect a step saw, once,
with a CHECK holding each family to its own codes and no free-text
column. Its repository inserts once and does nothing else; the domain
holds the code lists, built from the defect classes' unions. Nothing
records a defect yet (PT-16b) and nothing reads one (PT-16c). Still 13
checks.*
*Amended in PT-16b — defects recorded by the composition plan,
composition and the final validation (ADR-0244, no migration;
`docs/api-changes-pt-16b.md`): each runner's sweep records the defect
it caught, under its own step, in its own write once any transaction
of the failed step has ended, with the scoped candidate's
organization; a failed record changes nothing and is offered again
when its subject is next taken up. The production assembly requires
the recorder; the development assembly builds it. Nothing reads a
record yet (PT-16c). Still 13 checks.*
*Amended in PT-15a — the one-pass command (ADR-0245, no migration;
`docs/api-changes-pt-15a.md`): after a start the check accepts,
`main.ts pass` loads the pass, which builds the assembly with one
process runner, wrapped so only the two absolute programs launch, and
the defect repository, runs each of the eight steps' `runOnce` once
with the pass size and ends with one line, exit code 0, or 3 when a
step throws. No loop, wait, self-start or signal handler; the count
tables are shared with the development command. A refused start
builds nothing, and every production start is refused until a route
exists. Still 13 checks.*
*Amended in PT-15b1 — the worker's bundle, built in its own stage
(ADR-0246, no migration; `docs/api-changes-pt-15b1.md`): a `bundle`
stage on the media suites' stage makes `worker.mjs` with esbuild, with
the ops build's two refusals and its client folder, and refuses a
bundle naming `sharp`, `nodemailer`, `@aws-sdk`, a provider class or
host, the test provider's kit or a fixed `NODE_ENV`; WaveSpeed's host
is admitted once, as the web schema's default. A bare run of the
bundle exits 2. The worker imports storage through two narrow
subpaths. The image is unchanged until PT-15b2; CI's `worker-image`
job builds the stage. Still 13 checks.*
*Amended in PT-15b2 — the worker image runs its bundle (ADR-0247, no
migration; `docs/api-changes-pt-15b2.md`): the runtime stage copies
the bundle stage's `/out` to `/app`, installs `ca-certificates`, sets
`NODE_ENV` and the two certificate names as the ops image does, and
runs `node /app/worker.mjs` as its entrypoint, with no `CMD` or
`WORKDIR`. CI lists `/app` exactly, proves the two programs, the
engine and the certificates, runs the check by `--entrypoint`, and
runs three refusals offline: exit 2 with no argument, and exit 4 with
`pass`, with no settings and with a complete, fake production
environment refused for want of a route alone. Still 13 checks.*
*Amended in PT-16c — the operator's defect listing (ADR-0248, no
migration; `docs/api-changes-pt-16c.md`): `list-work-defects` lists
the work defects recorded at or after an instant, of every
organization or of one, one line each and a count, and audits each
organization listed in the read's own transaction before anything is
printed; an empty result audits nothing. It refuses arguments and
environments as provisioning does, showing no value. It runs against
development and CI databases only: the ops image holds no listing
code, its Dockerfile and CI job are unchanged, and the listing's own
role, grants, secret and job wait for PT-22a or the
job-declaration row, before A5. Still 13 checks.*
*Amended in PT-20a — the content check's port and fake (ADR-0249, no
migration; `docs/api-changes-pt-20a.md`): `@app/domain` holds
ADR-0052 Decision 15's eleven categories, the check's request, whose
photos are read only through a read bound to the organization and the
asset, and `acceptVerdict`, which refuses an `ALLOWED` that does not
name every item and any finding off the request or outside the eleven.
`@app/ai-providers` holds a test check with fixed markers, refused in
production, given or ambient, and unless `VIDEO_PROVIDER` is `fake`;
the web app's `contentModeratorFor` hands it out there and a check
that answers every request `UNAVAILABLE` everywhere else. Nothing
calls it yet: the start takes it in PT-20b1. Still 13 checks.*
*Amended in PT-21a1 — the free-retry allowance and its decision
(ADR-0250, no migration; `docs/api-changes-pt-21a1.md`): `@app/domain`
gives each Unit period's allowance, 3, 10 or 30, from the plan it
froze alone, through a mapping from the schema's plan keys that a test
holds to the schema; the closed outcomes and reasons; and the pure
decision, which reads the candidate's facts and declines at the
request's limit or the allowance. The limit is a required input with
no default (Q3). Nothing counts, stores or runs it yet: PT-21a2 adds
the table, PT-21b1 and PT-21b2 the step. Still 13 checks.*

**The production scheduler is not activated by this phase.** Cloud Scheduler
requires explicit CTO activation approval, and the timing values it needs —
stale-`SUBMITTING` threshold, signed-URL TTL, cadence, batch size, worker
concurrency — must come from measured production evidence rather than guesses
(ADR-0054 Decision 4).

## Phase 8 — Closed Beta and launch

Scope:

- **3–5 real-estate companies** in Closed Beta, with hands-on online onboarding
- onboarding and support process
- generation quality and cost tuning
- performance/load testing, which is also what sets the production scheduler's
  timing values
- user feedback and defect closure
- launch metrics and **validation of provisional pricing** — notably the
  additional-storage figure (ADR-0053 Decision 4)

Completion criteria (ADR-0053 Decision 12): 3 companies actively using the
system, 30+ real properties, 100+ completed videos, technically valid deliverable
success rate ≥ 98%, manual operator intervention < 5%, and the core generation
flow completable without support — with these **zero-tolerance** gates:
erroneous/double Unit consumption 0, duplicate Provider charging from blind retry
0, cross-tenant data exposure 0, Sev1 incidents 0, loss-making Jobs 0.

**Customer aesthetic satisfaction is useful feedback but is not a technical
launch gate.** Zero-tolerance gates are not negotiable against percentage KPIs.

## Post-release roadmap

Explicitly deferred, and explicitly retained so none of it is lost:

**Authentication**

- Microsoft Entra ID SSO
- Google SSO
- organization-level SSO-required mode
- possible password-login disablement for SSO-enforced organizations

**Product modes**

- virtual staging
- renovation proposal

**Sharing**

- customer-facing share links: `video.share`, version-fixed links, expiry
  24h/7d/30d (default 7d), optional or organization-required password, view-only
  default, download only when the creator holds `video.download`, manual revoke,
  invalidation on new-version replacement, audit, a VTaVision-hosted share page
  that shows the AI disclosure **even for Mode C** videos, and a traffic Safety
  Guard

**Branding**

- multi-brand, branch-specific logos and templates

**Support knowledge base and assisted triage**

Not in the initial release, and not to be implemented early. The approved
direction:

- maintain a customer-facing **product manual / Knowledge Base**;
- **classify incoming support and incident requests automatically**, triaging on
  severity, security relevance, billing relevance and support topic;
- let routine product and how-to questions be answered by a **support chatbot
  grounded in the approved manual / Knowledge Base**;
- **escalate anything requiring human judgment or privileged action** to support
  staff.

Cases that must generally escalate to a human: suspected security incidents;
possible tenant-boundary or data exposure; billing disputes or billing mutation;
legal and contractual requests; account or permission recovery requiring
privileged action; Sev1 incidents; and any case where the chatbot lacks adequate
authoritative documentation.

**The chatbot must not obtain privileged tenant access merely because it is a
support interface.** A support surface is not a support privilege — the
privileged-access rules of ADR-0054 Decision 6 apply to it exactly as they apply
to a human operator, and nothing about it may reach the operator-recovery
privilege of ADR-0052 Decision 20.

**Other**

- restore-old-version-as-current
- additional Provider routes beyond one primary and one defined fallback

## Delivery rules

Each phase requires:

1. repository inspection and gap analysis,
2. smallest viable vertical milestone,
3. implementation on a dedicated branch,
4. automated checks,
5. phase completion report,
6. focused commits,
7. Pull Request review and merge before the next phase.

Do not mark a phase complete based only on screenshots or documentation. Completion requires working code, test evidence, and merged changes.