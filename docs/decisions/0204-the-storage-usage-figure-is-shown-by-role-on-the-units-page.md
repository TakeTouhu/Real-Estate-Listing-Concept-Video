# ADR-0204 — The storage usage figure is shown by role on the Units page

Status: Accepted (PT-5a, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5. No migration. The plan named ADR-0201 for
it and the CTO's split table ADR-0202; the numbers moved with the ADRs
merged before it. PT-5c takes no ADR of its own (the CTO's `*`
convention): what it is to build is recorded here as "Built in PT-5c",
planned, not built.

## Context

The owner's Q10 (ADR-0194 Decision 4) gives the usage figure to OWNER,
ADMIN and BILLING. ADR-0198 defines usage and the caps; ADR-0200,
ADR-0201 and ADR-0203 refuse uploads and video starts with it, and
show no figure. The CTO's call C10 puts the figure on the Units page.

The plan first gated the figure on `billing.view`. That permission can
be granted to any member (`GRANTABLE_PERMISSIONS`; the critique's
T11), which would widen Q10. The CTO's call C15 decides by role; the
plan's O5 is withdrawn.

## Decision 1 — Who sees the figure: by role

`maySeeStorageFigure(role)` is true for `OWNER`, `ADMIN` and `BILLING`
and for no other role (Q10 as written, C15), as
`mayChangeMfaRequirement(role)` decides by role.

- No grant confers it. A `MANAGER`, `CREATOR` or `VIEWER` granted
  `billing.view`, or holding `unit.view`, sees no figure.
- It is organization-wide, like the Units. The caller must be a member
  of the organization asked; anyone else is `FORBIDDEN`, and the
  Units page answers that as it answers any refusal there. A member of
  one organization learns nothing of another's.
- The Units page itself needs `unit.view` (ADR-0066), which all three
  roles hold by template, so each of them sees the figure there.

## Decision 2 — What the figure reads

`StorageStandingService.standing(actorUserId, organizationId)` answers
one of:

- `HIDDEN`: the member's role does not see the figure. Nothing more is
  read.
- `NO_PLAN`: the organization has no subscription row. No usage is
  read.
- `STANDING`: the level (`UNDER`, `WARN_80`, `WARN_90`, `FULL`) with
  `usedBytes` and `capBytes`.

A plan counts from its row, started or not, as it does for uploads
(Q1, CTO call C1): an organization whose plan starts later can already
upload, so it already sees its figure. This differs from the video
start's `NO_PLAN` (ADR-0203), which needs a started plan to open a
Unit period.

The numbers are the uploads' and the start's own:

- **Usage** is `createStorageUsageReader`'s one statement (ADR-0198,
  ADR-0199), run outside any transaction and without the
  organization's lock, as the start reads it (CTO call C3). No
  `excludingAssetId` is passed.
- **The cap** is `planStorageCapBytes`, the catalog's.
- **The level** is `storageStanding`, in integers (CTO call C4).

PT-5a shows the bytes. The level is returned with them but not shown
here.

## Decision 3 — How the figure is written

"Storage: 41.2 GB of 50 GB used (82%)", on its own card after the
plan's cards, in English like the rest of the UI (CTO call C17).

- **GB is 10^9 bytes** (Q14), the catalog's `STORAGE_BYTES_PER_GB`.
- **Usage** is written in GB to one decimal, cut, never rounded up:
  49.99 GB reads "49.9 GB".
- **The percentage** is `floor(usage * 100 / cap)`, in integers.
- **The cap** is the catalog's whole GB: 50, 200 or 500. A cap that
  is not a whole GB, which the catalog does not hold, would be cut to
  one decimal.

The rule, and why: neither number is rounded up. So the figure reads
the cap's number and 100% only once usage reaches the cap, which is
exactly when uploads and starts are refused (`FULL`). The shown
percentage also crosses 80 and 90 at exactly the levels'
thresholds, since `floor(usage * 100 / cap) >= 80` holds exactly when
`usage * 100 >= cap * 80`. The cost is at the low end: usage under
0.1 GB reads "0.0 GB", and under 1% reads "0%". Usage can pass the
cap through work already admitted (Q16, ADR-0198 Decision 3); it is
shown as it is: "51.3 GB of 50 GB used (102%)".

## Decision 4 — Viewing writes nothing

Showing the figure writes nothing and audits nothing (Q13). Each
render of the Units page reads usage once for a member who sees the
figure, and not at all for one who does not, or for an organization
with no plan.

## Decision 5 — Where the figure is, and what PT-5c adds

The figure is on the Units page only (CTO call C10). Built in PT-5c
(planned, not built here):

- the 80%, 90% and full notices on the dashboard and the Property
  page, computed on each render (Q9), with no figure in them, to the
  audiences of Q10 (90%), CTO call C16 (80%) and CTO call C14
  (Full);
- the upload panel blocked with no plan or at 100%, while the server
  still refuses on its own.

## Decision 6 — The owner's open calls

Owner calls 1 and 2 are unanswered. The figure counts what the uploads
count (ADR-0198 Decision 5): a photo rejected in analysis review as
`READY` (Owner call 2(a); this interim fails closed), a `FAILED`
photo's kept original as 0 (Owner call 2(b), Q7 as written), and
content whose deletion is requested, or whose Property is deleted, as
0 though its bytes stay stored (Owner call 1, Q6). So the figure is
the one the refusals use, and it changes with theirs when the owner
answers.

## Not decided here

- The notices and the blocked upload control (PT-5c, Decision 5).
- Email notices (Q9, later), the +50 GB blocks (Q11) and Enterprise
  per-contract caps (Q15).
- Japanese copy: the UI is English (CTO call C17), and a Japanese
  catalog (`docs/UXFlow.md`, "Accessibility and localization") is a
  TODO item.

## Consequences

- An `OWNER`, `ADMIN` or `BILLING` member sees how much of the plan's
  storage the organization uses. No other member does, whatever it is
  granted.
- `StorageStandingService`, `StorageStandingView` and
  `maySeeStorageFigure` are exported from the storage-quota module;
  the web app builds the service with the uploads' usage reader.

## Risks

- **One usage read per Units page render** for a member who sees the
  figure. PT-3a2 measured the read on a large organization: 102 to
  175 ms through Prisma with its index (ADR-0199 Decision 2), 122 to
  162 ms once a connection settles on the generic plan; its cold
  `EXPLAIN (ANALYZE)` in `psql` took 910 ms (`migration-notes.md`,
  "PT-3a2"). The video part's cost is open in `TODO.md`. The page is
  not cached.
- **The membership, its grants, its groups' permissions and the
  subscription are read twice per render** for such a member, once by
  the Units overview and once by `StorageStandingService`, each
  authorizing on its own. These are key lookups; the usage statement
  is read once.
- **The figure is read without the lock,** so an upload committing at
  the same instant may not be in it yet. It is a display; every
  admission reads usage again under its own rules.
