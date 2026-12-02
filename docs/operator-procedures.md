# Operator procedures

**Target procedure: not in force until PT-10 and G1 provide the job.**

This file describes how VTaVision is to give a sales-assisted
customer's organization its plan in production. It is written ahead
of the job it uses: nothing here runs today, and no step may be taken
in production before every precondition below holds. The owner's
answers it follows were given on 2026-12-02 (ADR-0207), so they are no
longer a precondition. The command is `provision-subscription`
(ADR-0066 Decisions 1 and 2, hardened by ADR-0205) in the ops image
(ADR-0206). On a development machine, use `docs/local-setup.md`,
sections 4b and 9, instead.

## Giving an organization its contract's plan

### Preconditions

All of these hold before the first production run:

1. **The job exists.** PT-10 has made the ops job from the image
   digest CI built from the released commit, with the run model of
   ADR-0206 Decision 4 and a policy test for each of its lines:
   - an execution overrides the arguments only, never the
     entrypoint, environment, image, service account, secrets or
     network;
   - run permission is on the ops job alone, for the people of
     "Who may run it" below;
   - the run permission does not cover the migrate job, updating or
     deleting either job, acting as their service accounts or reading
     their secrets (the CTO's S2);
   - the job's database role holds exactly
     `infra/database/provision-subscription-grants.sql`; no runner
     receives the credential through the job, and how the job
     receives it is PT-10's (the CTO's S15);
   - no scheduler or trigger; retries 0 and a task timeout of 300
     seconds (ADR-0207, Q9).
2. **G1 has run it in staging,** and its measurement confirms the
   300-second timeout (Q9).
3. **The execution record is proved (the CTO's S9).** G1 shows that
   the platform's execution record of a **refused** run holds the
   authenticated principal, the arguments and the exit code; that the
   named runners cannot delete or alter it; and that its retention is
   set as the CTO's call C-7 says (7 years, ADR-0053 Decision 7's
   audit retention). A refused or replayed run writes no audit entry
   in the app (ADR-0066 Decision 1; the PT-9 plan's call C9), so this
   record is its only audit. If the arguments are not recorded, C9 is
   revisited through a new ADR, never by editing ADR-0066. G1 also
   shows that the job's log, which holds another organization's plan,
   start and contract reference after a conflict refusal, is readable
   only by the people of "Who may run it" (ADR-0205, "Accepted cost";
   ADR-0207, Q1).
4. **Break-glass is audited.** The mechanism that audits a
   break-glass SQL statement works (the CTO's call C-10), because a
   mistaken provision is corrected only that way (below).
5. **The purchase page is closed in production** (PT-9e; ADR-0207,
   Q7), since a provisioned plan reaches it.
   *Amended in PT-9e: built (ADR-0210). After step 4 the Units page
   says "Additional Units are not sold yet." and nothing can be
   bought.*
6. **G3 is authorized** (A4).

**Enterprise is not provisionable** until PT-9d1 and PT-9d2 have
merged (ADR-0207, Q2(a)); until then, provision Standard and Premium
only. After them, the agreed monthly amount, tax-exclusive and at
least ¥1 (Q2(b)), is given as PT-9d1 adds it, and first Enterprise
contracts stay at the catalog's 30 users and 500 GB (ADR-0194, Q15).

### Who may run it

The owner and at most one delegate the owner names, each with a
personal cloud identity and 2-step verification (ADR-0207, Q1). The
permission to execute the ops job is standing, for those two only,
until operator sign-in exists (PT-22a). If the platform cannot limit a
run to its arguments, that risk is accepted only with these two
runners and the narrowed role of precondition 1 (ADR-0206 Decision 4,
"Residual risk"); otherwise G3 waits. Nobody else is given the
permission, and nobody needs the database credential.

### Steps

1. **Contract and activation (Q3).** The contract is executed. The
   owner, or a named sales lead, confirms in writing (email is enough)
   that this contract's plan may start. Whether payment must be
   received first is stated in the contract. A Standard or Premium
   contract's term, cancellation and refund are ADR-0053's self-service
   terms (Decision 1A's term, Decision 3A's cancellation and refund),
   restated in the template (Q8).
2. **The organization (Q4).** The customer's future `OWNER` signs up,
   verifies their email address, turns on MFA and creates the
   organization in the app. VTaVision creates no organization and
   invites no one. The `OWNER`'s "Units and plan" page then says
   "This organization has no plan yet."
3. **Tie the organization to the contract (Q5).**
   - The `OWNER` sends the address of that page, which ends
     `/organizations/<id>/units`, from the email address the contract
     names. The operator takes `<id>` from it.
   - Before running, the operator calls back the contact the contract
     names, on the number the contract gives, and confirms the
     request.
   - No lookup, search or database read is done. That is the PT-9
     plan's call C7, a CTO call (the CTO's call C-14). The plan's G-11
     said ADR-0054 forbids such a lookup; it does not. ADR-0054
     Decision 6 forbids support staff unrestricted cross-tenant
     browsing, and calls routine direct-database tenant bypass not an
     acceptable support process (the CTO's S14).
4. **Run.** The operator executes the ops job, overriding its
   arguments only, with exactly these options, every one required. The
   platform's execute command is PT-10's to name. No address, password
   or token is ever typed.

```text
--organization <id>
--plan standard|premium
--starts <the contract's start, with its offset, e.g. 2027-01-01T00:00:00+09:00>
--contract <the contract's number>
--operator <the operator's own name>
--reason "Contract <number>, <the order it fulfils>"
```

   The plan's Units, users and storage come from the catalog, not the
   command (ADR-0053 Decision 1). A start still ahead is a plan, and
   uploads open at once (ADR-0194, Q1).
5. **Read the result** (ADR-0066 Decision 1; ADR-0205 Decision 2).
   With retries 0, the platform never runs it again by itself. A run
   ended by the 300-second timeout with no result line counts as exit
   3 (inferred: the replay rule makes the second run safe); if a result
   line was printed before the timeout, that line stands. A line
   `Disconnect failed (<code>); the result above stands.` changes
   nothing above it.

| Exit | The line begins | What to do |
| --- | --- | --- |
| 0 | `Provisioned organization …` | Done: go to step 6. |
| 0 | `Organization … already has exactly this plan` | Done earlier; nothing was written. Go to step 6. |
| 1 | `Refused …` | Stop. Nothing was written. Check the id and the contract with the customer through step 3. A corrected id or contract, checked through step 3, may be run; a refusal is never "fixed" by changing the facts to fit. |
| 2 | A fixed line and the usage | The arguments were unusable, and no value is shown. Correct them and run it again. |
| 3 | `Not completed (<code>)` | Whether anything was written is not known. Run it again with identical arguments: a replay writes nothing. If it persists, it is an incident (database or platform). |
| 4 | `Not started: …` | Nothing was written. The job's configuration must change before it is run again; do not run it again as it is. |

6. **Confirm with the customer.** The `OWNER` reloads "Units and
   plan", which now names the plan ("Premium plan", for example).
   Uploads (ADR-0194 Decision 1) and member invitations, which also
   need a plan, are open.
7. **Keep the evidence.** Keep the contract's number, the written
   confirmation of step 1, and the run's date and time. The audit
   entry `subscription.provisioned`, which holds the declared operator
   and reason, and the platform's execution record, which holds the
   authenticated principal, are the run's record.

### A mistaken provision (Q6)

A subscription is written once and no command changes it, so a wrong
organization, plan, start or contract cannot be corrected by running
the command again. Until plan changes exist (the billing plan), a
mistaken provision is an incident (ADR-0207, Q6):

- the owner approves each case under break-glass, which ADR-0054
  Decision 6 keeps for exceptional cases (an explicit reason, highly
  restricted, fully audited, post-event review, and customer
  notification or assessment where appropriate);
- the case is recorded as an exception in a new ADR;
- the correction is audited by the mechanism of precondition 4.

Step 3 is the prevention.

### What this procedure never does

It reads no customer content, searches no organization, changes no
member, permission or existing plan, adds no Unit block and charges
nothing (ADR-0066 Decision 2; ADR-0054 Decision 6). Stripe stays
blocked. `cancel-unit-purchase` and `export-unit-purchases` stay
development-only (ADR-0207, Q7).

## Enterprise: the agreed monthly amount (PT-9d1)

*Added in PT-9d1 (ADR-0208).* Enterprise is provisionable in
production once PT-9d1 **and** PT-9d2 have merged (ADR-0207, Q2(a)),
and the preconditions above hold. Until both merge, the
Preconditions note on Enterprise above stands, and only Standard and
Premium are provisioned.

For an Enterprise contract, step 4 runs with these options, every one
required:

```text
--organization <id>
--plan enterprise
--monthly-amount-yen <the contract's agreed monthly amount, whole yen, tax-exclusive, at least 1>
--starts <the contract's start, with its offset, e.g. 2027-01-01T00:00:00+09:00>
--contract <the contract's number>
--operator <the operator's own name>
--reason "Contract <number>, <the order it fulfils>"
```

- The amount is digits only, with no `¥`, comma, sign or decimal
  point, and tax-exclusive (ADR-0093 Decision 2), from ¥1 (ADR-0207,
  Q2(b)). It is written once with the plan, like every other fact.
- `--monthly-amount-yen` is refused for Standard and Premium, so their
  step 4 is unchanged.
- In step 5, the receipt states the amount, as `Enterprise,
  invoice-paid, ¥298,000 a month tax-exclusive, from …`. Check it
  against the contract. A replay with the same amount writes nothing;
  a different amount is refused (exit 1), and a mistaken amount is a
  mistaken provision (Q6, above). A refusal says only whether an
  amount is recorded, never the figure.
- First Enterprise contracts stay at the catalog's 30 users and 500 GB
  (ADR-0194, Q15).

*Amended in PT-9d2: the revenue reader counts the recorded amount
(ADR-0208, "Built in PT-9d2"), so with PT-9d2 merged Enterprise is
provisionable in code, as Standard and Premium are. In production it
still waits on the six preconditions above, among them PT-10's job,
G1's run and A4's authorization of G3. Until PT-9d3 merges, the
Units page shows an Enterprise organization the ¥298,000 list price,
not the agreed amount (ADR-0207, Q2(c)).*

*Amended in PT-9d3: the Units page now shows an Enterprise
organization's `OWNER`, `ADMIN` and `BILLING` members, and any other
member holding both `unit.view` and `billing.view`, the agreed amount
recorded in step 4, as `Paid by invoice · ¥<amount> excluding tax per
month`, not the list price (ADR-0209). A row with no amount, written
before PT-9d1, still shows ¥298,000.*
