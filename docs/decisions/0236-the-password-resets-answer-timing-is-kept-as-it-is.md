# ADR-0236 — The password reset's answer timing is kept as it is

Status: Accepted (PT-13c1, 2026-12-09). The CTO's decisions for PT-12
to PT-13c of 2026-12-09, calls C-14 and C-15 and findings F17, S6 and
S12, and the product owner's answer to Q6 (T10) of the same day. A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26. It answers the question ADR-0166 Decision 5 left
to the product owner. It records only: no code, text, setting,
infrastructure value or test changes. No migration; CI still runs 13
checks.

Builds on: ADR-0130 (sign-up's answer for a taken address), ADR-0131
and ADR-0133 (the reset and its one answer), ADR-0166 Decision 5 and
ADR-0168 (the reset waits for its email), ADR-0172 (the reset's
limits), ADR-0173 (sign-up's limit) and ADR-0234 (a send's deadline).

## Context

A reset answers the same words for every address, but it answers after
its email is sent, so its delay can tell an address that has an account
(`TODO.md`, "Open in RD-6a"). The CTO put this to the product owner as
Q6 (T10), with three options: A, keep it and accept the risk; B, answer
first and send the email right after, in the same server; C, hold every
answer to a fixed time, a timer in our code, not recommended.

## Decision 1 — The owner's answer of 2026-12-09 (Q6)

Q6 was asked on card 1, with Q1 to Q3 (C-16). On 2026-12-09 at
01:41:52Z the product owner tapped "全部おすすめで" ("all as recommended")
on that card, so Q6 is answered A: the reset keeps its answer and its
timing as they are, and the owner accepts that the answer's delay tells
whether an address has an account. The reset's text is unchanged
(C-14).

## Decision 2 — What a reset does, as built

Read in `apps/web/src/lib/password-reset.ts`, its route
`apps/web/src/app/api/auth/reset-password/request/route.ts` and
`PasswordResetService.requestReset`, unchanged here:

- A post from another site is refused before any of this, the same
  for every address (ADR-0174).
- The request is counted by its client address, when it has one, then
  by the typed address, before any lookup (ADR-0172 Decision 1).
- A request a limit refuses answers `limited` with its wait; every
  other same-site request answers `sent`. Both are the same words for
  every address, whether an account uses it or not and whatever went
  wrong, a limiter's failure included.
- Only an active account adds work before the answer: a link kept with
  its audit entry and the whole send, which ends within ADR-0234's
  deadline. Any other request the limits let through answers without
  them, an address no email can reach before any lookup. A failed send
  still answers `sent`, once it has failed.

## Decision 3 — What an observer learns

The words never tell whether an account uses an address; the time does.
A request the limits let through answers later when an active account
uses the address, by the time a link write and a send take, so one
timed request can tell. It does not tell a disabled account from none,
and a refused request tells nothing by its time, since it ends before
the lookup. Such a probe also emails the account a link, so its holder
can see it.

Sign-up already tells this, more cheaply, for any account, a disabled
one included. Past its checks on the address and the password, which
come before the lookup, it answers "Email is already registered" for a
taken address (ADR-0130), making no account and emailing no one, so
the holder never sees it; for an address with no account it makes one
and mails its verification link. It is counted by client address
alone (ADR-0173); the reset by client address and by typed address
(ADR-0172). Closing the reset's signal alone closes nothing while
sign-up's answer stays (S6).

The reset's limit by typed address counts whoever types the address,
so anyone can spend an address's requests and keep its holder from a
link until the window ends (ADR-0172). It exists today, is recorded
here as S12 and C-14 ask, and is kept unchanged. The risk the owner
accepted with A is the timing signal alone.

## Decision 4 — When it is reconsidered

With sign-up's answer: if the product owner changes what sign-up says
for a taken address (`TODO.md`, "Open in RD-7e"), the reset's timing
is put to them again, and B is the option worth building with it.

## Considered and not done

- **B, answer first and send after, in Next.js `after`.** A seam,
  `afterAnswer`, in `password-reset.ts`, with the limiter kept in the
  answer path and its failure still answering `sent` (S6). `after` is
  best effort: its work is lost on a crash, a deploy or a scale-in.
  Its CPU after the answer needs `web_cpu_always_allocated` true, a
  monthly cost (T4) and a new entry in `infra/approved-values.json`;
  the same variable keeps the ClamAV sidecar's CPU on too, and an idle
  instance can still be scaled in (F17). G1 and G3 would then need
  that CPU setting. It would also need the owner to confirm that this
  one-off step is not a scheduler (ADR-0054 Decision 7). Not built.
- **C, hold every answer to a fixed time.** A timer in our code, and it
  fails whenever a send outlasts it.
- **An outbox row for every address, sent later.** It needs a worker
  trigger, blocked by ADR-0054 Decision 7.

## Consequences

- Nothing in the product changes. `TODO.md`'s reset item ("Open in
  RD-6a") is answered; sign-up's item ("Open in RD-7e") is amended and
  stays open.

## Tests

None added: nothing changes. `tests/api/password-reset-routes.test.ts`
already holds the one answer for an address with an account and one
without, for a failed send and for a refused request.
