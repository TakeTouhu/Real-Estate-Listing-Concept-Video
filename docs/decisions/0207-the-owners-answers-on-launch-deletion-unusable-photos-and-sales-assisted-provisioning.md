# ADR-0207 — The owner's answers of 2026-12-02 on launch deletion, unusable photos and sales-assisted provisioning

Status: Accepted (PT-9c2, 2026-12-02). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (row
PT-9 of the plan named in
`docs/production-readiness-part2-gap-analysis.md`). No migration, no
code. It records the product owner's answers and which milestone
builds each. It decides nothing beyond them, and it edits no merged
ADR: each ADR named below stays as written, and this record is what
later documents cite for the answers.

## Context

Eleven questions were open, each with a proposal the CTO recommended:

- **Owner calls 1 and 2** of the launch gates PT-1 to PT-5, Owner call
  2 in two parts, (a) and (b)
  (`/mnt/project-files/cto/part2/pt1-5/decisions.md`, "Owner calls";
  ADR-0196, ADR-0198 Decision 5 and ADR-0202 record them as pending).
- **Q1 to Q9** of PT-9, the operator command's production use
  (`/mnt/project-files/cto/part2/pt9/owner-questions-ja.md`, the CTO
  decisions' section 6). ADR-0205 leaves Q1 open, and ADR-0206
  leaves Q1 and Q9 open.

On 2026-12-02 at 00:26:57Z the product owner answered
「全部おすすめで」 ("all as recommended") to the list of recommended
options. So each answer below is the proposal as it was put to them,
in substance; no document in the repository held these answers
before this ADR.

## The answers

### Owner call 1 — launch deletion: yes

Deletion launches with all four of PT-3c's departures from ADR-0052
Decision 17 (ADR-0202, "Departures"): no customer restore; a deleted
Property neither previewed nor downloaded from its pages; deleted
bytes kept, uncounted, beyond 30 days; a video freed only with its
Property. Restore, trash preview, project deletion and physical
deletion come with the trash lifecycle, which is **not a launch
gate**.

**Built by:** nothing; this is what PT-3c built. The trash lifecycle
stays later work (`TODO.md`, "Build the 30-day trash lifecycle").
ADR-0052 Decision 17 is not amended: launch departs from it as above
until the trash lifecycle is built.

### Owner call 2(a) — a photo rejected in analysis review: no

Such a photo is not "rejected" under Q7 and Q17 of ADR-0194: a review
rejection is a decision about a valid photo. Its files are kept and
counted while stored, until the customer deletes the photo.

**Built by:** as built (ADR-0196 Decision 4, ADR-0198 Decision 5); no
change.

### Owner call 2(b) — a photo whose processing failed: yes

When image processing fails, its original is deleted, and the upload
panel sends its kept file again through a new link. After a scanner
outage, which no customer can cause, the original is kept. Neither
counts (Q7). Once that is built, the bound ADR-0196 Decision 4 states
for a `FAILED` photo's original applies only to a scanner outage.

**Built by:** PT-2d, one small PR with its own ADR.

### Q1 — who may run the ops job, and on what terms

- **Who:** the owner and at most one named delegate, each with a
  personal cloud identity and 2-step verification.
- **Terms:** the run permission is **standing** for those two only,
  until operator sign-in exists (PT-22a), not granted per run.
- **Residual risk:** if the platform cannot limit an execution to its
  arguments, the risk ADR-0206 Decision 4 records is accepted, but
  only with those two runners and the narrowed database role
  (`infra/database/provision-subscription-grants.sql`); otherwise G3
  waits.

This answers ADR-0206 Decision 4's "standing until PT-22a unless Q1
chooses per-run expiry" and its residual risk, and names the "named
VTaVision operators" of ADR-0205's accepted cost.

**Built by:** the operator procedure (`docs/operator-procedures.md`)
and PT-10 and G1, which encode and prove the permission.

### Q2 — Enterprise among the first customers: yes

- (a) The amount was already decided on 2026-10-28 (ADR-0093
  Decision 2). PT-9d1 and PT-9d2 are built now. Until they merge,
  only Standard and Premium are provisioned in production; first
  Enterprise contracts stay at the catalog's 30 users and 500 GB
  (ADR-0194, Q15).
- (b) The lowest agreed monthly amount accepted is ¥1.
- (c) The Units page shows an Enterprise organization the agreed
  amount once it is recorded, not the ¥298,000 list price.

**Built by:** PT-9d1 (recording the amount, with (b)), PT-9d2 (the
revenue reader counts it) and PT-9d3 (the Units page, (c)).

### Q3 — what counts as commercial activation

ADR-0053 Decision 11's "commercial activation confirmation" is the
owner, or a named sales lead, confirming in writing (email is
enough), per contract, that the plan may start. Whether payment must
be received first is stated in each contract.

**Built by:** the operator procedure; PT-10 and G1 provide the job it
runs.

### Q4 — who creates the customer's organization

The customer's `OWNER` creates it in the app, as built; VTaVision
attaches the plan. ADR-0053 Decision 11's "Organization provisioning
→ OWNER invitation" is read that way for a sales-assisted customer:
VTaVision creates no organization and sends no `OWNER` invitation.

**Built by:** the operator procedure; nothing in the app changes.

### Q5 — how an organization is tied to its contract

The `OWNER` sends the address of their organization's "Units and
plan" page from the email address the contract names. Before running,
the operator calls back the contact the contract names, on the number
the contract gives.

**Built by:** the operator procedure.

### Q6 — a mistaken provision

Until plan changes exist, a mistaken provision is an incident: each
case is approved by the owner under break-glass (ADR-0054 Decision 6),
recorded as an exception in a new ADR, and audited by the mechanism
the CTO's call C-10 makes a G3 precondition. Prevention is Q5. This
does not amend ADR-0054 Decision 6: each case is its own exception.

**Built by:** the operator procedure; the audit mechanism is PT-10's
and G1's.

### Q7 — additional Unit purchases at the uploads-only launch

No. The purchase page is closed in production until generation exists
(Paid Provider Activation, A6), by a small launch-gate PR, with no
break-glass fallback. `cancel-unit-purchase` and
`export-unit-purchases` stay development-only (ADR-0206, "Not
decided here"; the PT-9 plan's call C1).

**Built by:** PT-9e.

### Q8 — terms of a sales-assisted Standard or Premium contract

The sales contract template restates the terms of a web sign-up,
ADR-0053's self-service terms: Decision 1A's term and Decision 3A's
cancellation and refund. ADR-0053 Decision 1A and Decision 3A are not
amended; the template carries the terms.

**Built by:** the sales contract template, before selling; nothing
in the repository.

### Q9 — the ops job's retries and timeout

Retries 0 and a task timeout of 300 seconds, confirmed by G1's
measurement (T8(k)). This is the "Q10" of ADR-0206 Decision 4's
quoted line, numbered Q9 as sent.

**Built by:** PT-10, which encodes them, and G1, which confirms them;
the operator procedure states them.

## Order

After PT-9c2: PT-9d1, PT-9d2, PT-9d3, PT-9e, then PT-2d.

## What this settles

- ADR-0202's departures, for launch (Owner call 1).
- ADR-0196 Decision 4 and ADR-0198 Decision 5: the review-rejected
  photo as built (2(a)); the `FAILED` photo's original, once PT-2d is
  built (2(b)).
- ADR-0205's accepted cost (who reads the job's log) and ADR-0206
  Decision 4's open lines and "Not decided here": Q1 and Q9.
- The S10 lower bound and the F9 Units-page price of the CTO's
  decisions for PT-9d1 and PT-9d3 (Q2).
- ADR-0053 Decision 11 as read for a sales-assisted customer (Q3,
  Q4), and its Decisions 1A and 3A in the contract template (Q8).

## Not decided here

- The S9 proof of the platform's execution record, kept 7 years (the
  CTO's calls C-7 and C-10), and an audit mechanism for break-glass
  SQL: G3 preconditions owned by PT-10 and G1.
- Who the delegate is: the owner names them.
- Each milestone's own decisions, in its own ADR or PR.

## Consequences

- `docs/operator-procedures.md` is the target procedure. Its
  preconditions no longer include the owner's answers; it is not in
  force until PT-10 and G1 provide the job.
- G3 no longer waits on the owner's answer to any of these eleven
  questions. Before the first production run, the procedure's
  preconditions remain (PT-10, G1 with the S9 proof, the C-10 audit
  mechanism, PT-9e, A4). Enterprise provisioning waits on PT-9d1 and
  PT-9d2 (Q2(a)), and selling a Standard or Premium contract waits on
  the template (Q8).
