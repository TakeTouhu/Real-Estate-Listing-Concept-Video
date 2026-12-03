# ADR-0221 — The engine's real-plan mode

Status: Accepted (PT-10a14, 2026-12-03). The CTO's decision of
2026-12-03, closing the CTO half of G1-09 (`docs/g1-check-list.md`,
"A real plan and the engine"). A milestone of production readiness,
part 2, approved by the product owner on 2026-11-26 (row PT-10). It
writes no owner value. No migration, no application code, no OpenTofu
code, no CI change. ADR-0214 to ADR-0220 are not edited;
`docs/release-procedure.md` and `docs/g1-check-list.md` are amended by
appending only.

## Context

P12 holds every input to CI's fake fixture (ADR-0214 Decision 4), so
the release procedure's engine step (step 4) can never pass a plan
made with G1's real inputs. ADR-0214 and ADR-0216 left "how G1's plan,
with real inputs, is checked" open, and PT-10a13 made it G1-09: no
apply follows until the CTO decides.

## Decision 1 — An explicit mode; CI's call unchanged

`node infra/policy/check-plan.ts <plan.json> <schema.json>` keeps
CI's mode exactly, P12's fixture equality included. Real-plan mode is
asked for by one third argument, the literal `--real`:
`node infra/policy/check-plan.ts <plan.json> <schema.json> --real`.
Any other argument is refused, exit 2, with the usage line: a third
argument other than `--real`, a fourth, `--real` first or second, or
anything after `--fields <schema.json>`. Exit 0 passes (the line
then says `Policies passed on a real plan:`), exit 1 is a refusal or
a file that is not JSON, exit 2 is the usage line. Vitest calls
`checkPlan(plan, schema, lists, "real")`; the mode defaults to CI's.
CI keeps running CI's mode on the fixture; no real plan enters CI or
the repository.

## Decision 2 — P12 in real-plan mode

Unchanged in both modes: the declared inputs are exactly
`inputs.json`'s names, each required, none with a default. In place
of fixture equality, each planned value:

- is the kind of value the fixture's is (a string, a number, true or
  false, a list or a map), and a map has the fixture's keys, so
  `secret_versions` names the nine containers and no other;
- holds none of the fixture's fake values or shapes, in any string
  at any depth: the fixture's project id `offline-google-ci` or region
  `zz-offline1`; CI's dummy token `offline-plan-not-a-token`; a host
  under RFC 2606's `example.com`, `example.net` or `example.org`, or
  named or under `invalid` or `localhost` (CI's earlier `ci.invalid`
  among them), so the fixture's domain, mail settings and runner;
  with `workloads` on, a digest of one digit repeated, as the
  fixture's zeros (Decision 4, item 4); a project id holding
  `google`, which Google refuses (inferred, PT-10 plan section 5); a
  region starting `zz-`.

`workloads` may be true or false in both modes. A value equal to the
fixture's that is no fake passes: `environment`, the sizes (the
owner's answer to PT-10 Q12), `smtp_port`, `smtp_tls`,
`forwarded_for_trusted_entries` and a version's number `1`. A value is
compared, never printed.

**What it relies on.** OpenTofu plans nothing when an input fails its
validation in `variables.tf` (the project id's and the region's form,
the domain's, `environment`, the runners, the Cloud SQL sizes, a
digest alone, a version's number, 1 to 5, 465 or 587, `implicit` or
`starttls`), so the engine does not repeat them. The rules already
reading inputs do so in both modes: P1 `workloads` true or false, P4
the certificate's `var.domain`, P8 one or two runners, each `user:`,
P13 a planned region, P14 each version a number. P11 reads the
planned containers' images, not the inputs: it holds each by digest
under the project's own registry path wherever a container is
planned, so with `workloads` on. With it off no container is planned,
and only OpenTofu's digest form and P12's fake check hold the four
image inputs (Decision 4, item 4).

**What neither holds.** Eleven inputs have no validation in
`variables.tf` and no rule holds their form: only P12's fake check
and P2's leak patterns, which read every planned string, read them,
so in real-plan mode any value of their kind that holds no fake value
or leak passes, a string's `""` included: the mail settings
`smtp_host`, `smtp_ehlo_name` and `email_from`, and the sizes
`web_cpu`, `web_memory`, `clamav_cpu`, `clamav_memory`,
`web_min_instances`, `web_max_instances`,
`web_concurrency` and `web_cpu_always_allocated`. In CI's mode
fixture equality held them. The web app's environment schema refuses
mail settings that are no DNS name or plain address when it starts
(`packages/shared/src/env.ts`); the person reading the plan at step 4
holds all eleven. No rule is added for them here; one would be the
CTO's (`TODO.md`, "Open in PT-10a14").

**Reserved names.** The engine cannot tell a real domain or project
from a made-up one; that is G1's, by reading the project and G1-26
(DNS and the certificate). It refuses the fixture's names, the RFC
2606 names that resolve (`example.com`, `example.net` and
`example.org`), and hosts named or under `invalid` or `localhost`.
It does not refuse RFC 6761's `.test` or `.example` top-level names:
no public DNS resolves them, a plan naming one gets no certificate at
G1-26, and the real-mode test uses `.test`, so that no real domain
enters the repository.

## Decision 3 — Every other rule, audited

No rule but P12 compares with a fixture value or a constant of CI's
plan. Each reads the project, the region, the domain and the runners
from the plan's own inputs, so a real plan is read as CI's: P1 (types,
APIs, `workloads` counts), P2 (secret containers, environment names,
leaks), P3, P4 (`var.domain`), P5 and P13 (`var.region`, compared
without case), P6 and P8 (accounts and roles built from
`var.project_id`, the view's condition from the region), P7, P9,
P10, P11 (`<region>-docker.pkg.dev/<project>/vtv-images/`), P14, P15
and P16 (destinations from the project and region). None changes.

## Decision 4 — What stays fail-closed, and G1 measures

CI plans with `-refresh=false` and no state, so every resource is a
create; G1's plan refreshes a state. What a plan of resources that
exist shows cannot be read offline, so no rule is loosened for it
(items 1 to 3 and 5); item 4 is the CTO's decision on the bootstrap's
first file, which narrows one P12 refusal to `workloads` on:

1. **A stored `""`, `false` or `0` counts as set.** Each "written or
   planned set" test refuses such a value, as ADR-0216 says of P15:
   P1's trigger fields, P2's value fields, P3's command, arguments,
   volumes and sandboxes, P4's refused fields (`cdn_policy`, G1-10,
   among them), P5's CORS, website and placement, P9's sidecar fields,
   P15's replica, pool and path fields, P16's writer identity. CI's
   create plan holds them null or unknown.
2. **A time field Google returns.** P7 refuses a classified time field
   planned not null with no entry. One planned null or unknown on a
   create but returned known once applied, such as a job's probe
   (G1-30) or a backend's `affinity_cookie_ttl_sec` (inferred), is
   refused.
3. **P2's text patterns read the whole plan.** A plan with state may
   hold the instance's `server_ca_cert`, planned unknown on a create,
   as Google's PEM certificate (inferred), in its planned values and
   its prior state: P2 refuses "a PEM block". A public CA certificate
   is no secret, but admitting one is a change of P2, the CTO's once
   G1 has read it.
4. **The bootstrap's image inputs (CTO, 2026-12-03).** The
   bootstrap's first apply comes before the registry exists, and
   `docs/release-procedure.md` (bootstrap step 3) has its file hold
   the four image inputs with digests of zeros, under the project's
   own registry path, not CI's strings, which hold the fixture's
   project and region and are refused. With `workloads` off no
   container is planned, so real-plan mode refuses a digest of one
   digit repeated only with `workloads` on:
   off, the zeros stand as an explicit "no image yet", which a
   made-up digest would hide; on, every image must be a real one
   (P11 holds its path).
5. **A binding or audit config destroyed.** P6 refuses a runner's
   binding or an audit config planned destroyed or replaced, as P5,
   P15 and P16 refuse their own. CI's create plan never plans a
   delete; G1's plan with state does when a person leaves
   `ops_runners`, whose bindings are counted, as a change of the
   delegate ADR-0207 Q1 allows would. That refusal goes back to the
   CTO (`TODO.md`, "Open in PT-10a14").

A replaced or deposed object is refused as destroyed by P5, P6 (the
runners' bindings and the audit configs), P15 and P16, as on CI's
plan. Each refusal G1 meets goes back to the CTO through a new ADR;
none is loosened in place (G1-09).

## Measured

No OpenTofu run: the engine reads JSON. The real-mode test plan is
`plan-good.json` with every fake value replaced by a placeholder (the
project `vtv-stg-test1`, the region `asia-northeast1`, hosts under
`vtv-stg.test`, digests of each image's name), not a plan OpenTofu
made of those inputs. It passes every rule in real-plan mode, with
`workloads` on and off; CI's mode refuses it on P12 alone, one line
per changed input; real-plan mode refuses CI's fixture on P12 alone.
It also passes with hosts under the `.example` top-level name, with
hosts under `notexample.test`, and with mail settings whose last
label merely ends in `invalid` or `localhost`.

## Not decided here

- Decision 4's items 1 to 3 and 5: G1 measures them (G1-09), the CTO
  decides. Item 4 is decided here.
- Whether G2's automation runs real-plan mode: G2's.

## Consequences

- The release procedure's engine step can pass a plan of real inputs,
  and a fixture value left in the input file fails it.
- CI's `infrastructure` check is unchanged, still 12 checks.

## Risks

- **A fake not on the list passes.** A placeholder that is none of
  the fixture's values or shapes, such as a made-up project id, passes
  P12; the person reading the plan (step 4), G1-26 and G1-35 meet
  it.
- **Decision 4 may block G1's second plan.** Its items are recorded
  so that G1 stops at the engine, never at an apply.
