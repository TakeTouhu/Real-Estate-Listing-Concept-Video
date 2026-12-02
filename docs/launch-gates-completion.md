# Completion: the launch gates PT-1 to PT-5

Plan: `/mnt/project-files/cto/part2/pt1-5/plan.md`, with the CTO's
decisions (`decisions.md`, which win over the plan) and the critique
(`critique.md`)
Owner's answers: Q1 to Q17 of 2026-11-27, recorded in ADR-0194
ADRs: ADR-0194 to ADR-0204; PT-2c1, PT-3c2 and PT-5c took none of
their own

The product owner made two launch gates of part 2: no upload without a
plan, and the storage quota of ADR-0053 Decision 4, each before
production uploads open. Both are complete in code once PT-5c merges:
every milestone of the CTO's split has a merged pull request, PT-3c
included. Each milestone wrote an API change summary, a Roadmap
amendment and a migration-notes section. This is not a Roadmap phase,
so no `phase-N-complete` tag is due.

## Milestones

| Milestone | Pull request | Merge commit | ADR | Migration |
| --- | --- | --- | --- | --- |
| PT-1 | #242 | `4dbf32cc` | 0194 | - |
| PT-2a | #243 | `9034d9fe` | 0195 | 36 |
| PT-2b | #244 | `d8ba1747` | 0196 | - |
| PT-2c1 | #245 | `eaecb0c7` | - (in 0197) | - |
| PT-2c2 | #246 | `7b2bc314` | 0197 | - |
| PT-3a | #247 | `d05b009c` | 0198 | - |
| PT-3a2 | #248 | `50ae4c8c` | 0199 | 37 |
| PT-3b1 | #249 | `e5c4705c` | 0200 | - |
| PT-3b2 | #250 | `254b2607` | 0201 | - |
| PT-3c | #251 | `01ce554d` | 0202 | - |
| PT-3c2 | #252 | `da125729` | 0202 D5 | - |
| PT-4 | #253 | `14890585` | 0203 | - |
| PT-5a | #254 | `576dd849` | 0204 | - |
| PT-5c | this PR | not merged | 0204 D5 | - |

Merge commits are from `git log --merges --oneline origin/main` at
`576dd849`. Migration 36 is `00000000000036_media_asset_byte_facts`,
37 is `00000000000037_media_asset_usage_index`.

## What the gates do, in code

- **No plan, no upload.** A link, a retry and a completion are refused
  `NO_PLAN` without a subscription row, audited (ADR-0194); the panel
  is blocked with the same words (PT-5c).
- **One link, one write**, no more than declared (ADR-0197).
- **The cap.** Usage counts originals, normalized copies, thumbnails
  and each project's current video (ADR-0198, Q4 to Q8). Links,
  retries, completions and the `READY` write are admitted under the
  organization's lock (ADR-0200, ADR-0201); a video start is refused at
  100% (ADR-0203); admitted videos continue (Q16).
- **Freeing space.** A member deletes a photo or a Property
  (ADR-0202).
- **Showing it.** The figure on the Units page, by role (ADR-0204);
  the 80%, 90% and Full notices and the blocked panel (PT-5c).

## Test results

Each merged milestone's results are on its pull request. PT-5c ran
locally: typecheck, lint, the unit suite, the Markdown column check
and the browser tests on PostgreSQL 16 with the machine's Chrome for
Testing 153 (`docs/api-changes-pt-5c.md`). The browser tests passed
over two runs: the local database stopped mid-run, and the six specs
it failed passed when re-run. CI's e2e job is the authoritative
result.

## Known limitations

- Usage passes 100% only through videos already admitted (Q16).
- Whether the 100% block applies to a paid regeneration and a charged
  recomposition is open (ADR-0203 Decision 5, `TODO.md`).
- No bound on the usage read's time or the lock's wait; the video
  part of the read is unindexed (`TODO.md`, "Open in PT-3a2").
- English copy only (CTO call C17).
- Deleted content's bytes stay stored and uncounted; no restore.

## Remaining before production uploads open (G3)

- **Owner call 1**: launch deletion with four departures from ADR-0052
  Decision 17 (`decisions.md`). Until answered, PT-3c is as built.
- **Owner call 2**: a photo rejected in analysis review keeps counting
  as `READY`, and a `FAILED` photo's original is kept and counts 0.
  Both interims fail closed or as Q7 is written.
- Left to later plans: the +50 GB blocks (Q11), email notices (Q9),
  Enterprise per-contract caps (Q15), a contract's end (Q2), and the
  releases not to roll back past in PT-10 and G2 (`TODO.md`).

## Amended in PT-9e — a further gate before G3

*Added in PT-9e (ADR-0210), outside PT-1 to PT-5.* Additional Unit
purchases are closed in production until generation is activated
(ADR-0207, Q7): the purchase service refuses every approval and
offers nothing where the configured or the ambient `NODE_ENV` is
`production`, and the buy page and the Units page say so with no form
or link. No setting or break-glass reopens it. Like PT-1, it is a
release not to roll back past (`TODO.md`, "Name the releases
production must not roll back past").

## Amended in PT-2d — Owner call 2(b) built

*Added in PT-2d (ADR-0211).* A photo whose image could not be
processed has its original deleted once `FAILED` is written, and is
completed again only after a retry's new link takes its file. After a
scanner outage the original is kept. Neither counts (Q7). With the
review-rejected photo kept as built (ADR-0207), the "Owner call 2"
item above is settled. PT-2d is a release not to roll back past
(`TODO.md`).
