# API Changes — PT-9c2

The operator procedure for provisioning a plan, and the owner's
answers of 2026-12-02 (ADR-0207). Production readiness, part 2.
**No API change: no route, request, response, stored value, setting,
permission, command, image, CI job or migration changes.** This PR
changes documentation only. The repository keeps no OpenAPI file; this
summary is the change record.

## What is added

- ADR-0207, "The owner's answers of 2026-12-02 on launch deletion,
  unusable photos and sales-assisted provisioning" (`docs/decisions`):
  the product owner's answers, all as recommended, to Owner calls 1
  and 2 of the launch gates and to PT-9's Q1 to Q9, and which
  milestone builds each. It decides nothing beyond them and edits no
  merged ADR.
- `docs/operator-procedures.md`: how VTaVision is to give a
  sales-assisted customer's organization its plan in production,
  headed as a target procedure, not in force until PT-10 and G1
  provide the job. Its preconditions include the CTO's S9: G1 shows
  that the platform's execution record of a refused run holds the
  authenticated principal, the arguments and the exit code, that the
  named runners cannot delete or alter it, and that it is kept 7 years
  (call C-7).
- `docs/local-setup.md`, section 9: building the ops image and running
  it against the development database, its address in an env file.

## What is amended

Italic amendments only: `docs/architecture.md` (the `apps/ops` row),
`infra/README.md` (the ops image), `docs/Roadmap.md`, the part 2 gap
analysis and `docs/decisions/TODO.md`, whose items these answers
settle are checked or amended, each citing ADR-0207. `TODO.md` also
gains a section, "Open in PT-9c2", for what the answers leave open:
PT-9e, the contract template, where the evidence is kept, and putting
the procedure in force.

## What does not change

`provision-subscription` and its exit codes (ADR-0066 Decision 1,
ADR-0205 Decision 2), the ops image (ADR-0206) and the grants file
are as PT-9c1 left them. Nothing runs in production: the job, its
role and its first run are PT-10's, G1's and G3's.
