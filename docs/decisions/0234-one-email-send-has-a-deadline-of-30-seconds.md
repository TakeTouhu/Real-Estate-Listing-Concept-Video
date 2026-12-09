# ADR-0234 — One email send has a deadline of 30 seconds

Status: Accepted (PT-13a1, 2026-12-09). The CTO's decisions for PT-12
to PT-13c of 2026-12-09, calls C-9 and C-10, and the product owner's
answer to Q4 of the same day. A milestone of production readiness,
part 2, approved by the product owner on 2026-11-26. It answers the
question ADR-0166 Decision 5 left to the product owner, and adds a
second named exception to the scheduler guard of ADR-0153 Decision 3.
No migration; CI still runs 13 checks.

Builds on: ADR-0153 Decision 3 (the guard counts `AbortSignal.timeout`
as a timer, comments included), ADR-0166 (the SMTP sender, its one
failure code and the library's limits), ADR-0168 Decision 3 (a failed
send logged by its code) and ADR-0223 (counter M6 classes each code the
app logs).

## Context

The SMTP sender sets the library's four limits: 10 s to connect, 10 s
for the greeting, 10 s for a DNS answer and 30 s of quiet while waiting
for any later reply (ADR-0166 Decision 5). Each ends a step, not the
send: a server that answers each step just inside the quiet limit holds
a sign-up, a reset or an invitation for minutes, and one that sends a
byte now and then holds it without bound. nodemailer 10.5.0, as
installed, has no limit for a whole send; it takes a per-send `signal`
and, when that signal is aborted, closes the send's connection and
rejects with the code `EABORT` (its `smtp-transport` and `errors`
modules, read). The signal is ours to arm, which is a timer in our
code, and a timer in our code needs the product owner's own yes.

## Decision 1 — The owner's answer of 2026-12-09 (Q4)

Q4 was asked on a card of its own (C-16): may the email sender keep
its own deadline for one whole send, a timer in our code, at a default
of 30 seconds? On 2026-12-09 at 01:41:50Z the product owner tapped
"はい、30秒": yes, 30 seconds. The alternatives not taken: no deadline,
with the risk accepted for G3, and 60 seconds. The answer covers this
one place only.

## Decision 2 — What the deadline covers

`SMTP_LIMITS_MS.send` is 30,000 ms, beside the library's four limits,
and is checked with them: a whole number from 1 to 2,147,483,647, or
the sender is refused as it is built. Each send arms
`AbortSignal.timeout(limits.send)` as it calls the library and passes
it as that send's `signal`. The deadline covers the whole send: DNS,
the connection, TLS, the greeting, the login, the envelope and the
message, through the server's answer to the message. The library's own
limits still end a step sooner where they apply. Node.js does not keep
a process running for this signal (checked on Node.js 22: a process
holding one exits at once).

## Decision 3 — What happens when it fires

The library closes the connection, and the send rejects as any other
failed send does: `PROVIDER_ERROR`, "The email was not accepted for
delivery (SMTP_SEND_DEADLINE)", with `details.smtpCode`
`SMTP_SEND_DEADLINE`. `smtpFailureCode` reads that from the error's
code, `EABORT`, never from its text; the sender passes no other signal,
so `EABORT` means this deadline. The web app logs it as ADR-0168
Decision 3 logs any failed send. `monitoring.json` must class each
code M6 counts (ADR-0223); this ADR classes the new code as an outage,
like `ETIMEDOUT`, the time limit it resembles. It is neither a
Node.js transport code nor a fallback, so ADR-0223's rule does not
class it; this is this ADR's own call.

Each flow treats it as it already treats any send that was not
accepted, with the texts it already has; nothing new is built. What a
flow wrote before the send stays written, nothing is sent again, and a
reset still answers the same for every address. An email cut at the
deadline may still arrive, as the email port already allows; the
member can ask again.

## Decision 4 — Named in the guard

The scheduler guard of ADR-0153 Decision 3 now allows exactly two
timers, each by file, name and count:
`setTimeout` once in `packages/video-providers/src/http.ts`, and
`AbortSignal.timeout` once in
`packages/storage/src/smtp/smtp-email-sender.ts`. A second timer in
either file, one anywhere else in an app's or package's sources, or
either one gone fails it. The guard does not read test files
(ADR-0153 Decision 3), so the helper that paces a trickling stand-in
server lives only in the sender's test file (C-9).

## Decision 5 — The library's limits stay (C-10)

10, 10, 10 and 30 seconds are unchanged. Setting them from the chosen
mail service's numbers is still open in `TODO.md` ("Open in RD-6a"),
waiting on that choice (T2).

## Considered and not done

- **Shorter library limits.** They shorten a slow server's hold but
  never end a server that sends a byte now and then.
- **A setting for the deadline.** The owner gave one value; tests pass
  a shorter one through the sender's options.
- **Reading the error's message or name.** A code is the only thing
  logged (ADR-0166 Decision 4).

## Consequences

- No sign-up, verification resend, reset or invitation waits more than
  about 30 seconds for its email.
- A server slower than that for a whole send fails every send, logged
  as `SMTP_SEND_DEADLINE`.

## Tests

`packages/storage/src/smtp/smtp-email-sender.test.ts`, against a local
stand-in server. One takes the whole email, then trickles its answer, a
line every 50 ms that never ends it: with a 300 ms idle limit that the
lines keep resetting, the send ends at a 1.5 s deadline with
`SMTP_SEND_DEADLINE`, on one connection, and the email is not sent
again. One that never finishes its greeting ends at a 400 ms deadline.
Run without the `signal`, the trickle test hangs until Vitest's limit;
with one line in place of the trickle, the idle limit ends it as
`ETIMEDOUT`. The limits are pinned at 10, 10, 10, 30 and 30 s. The code
is read from `EABORT` alone; a `send` limit out of range is refused;
the source keeps the `signal`. The guard test holds the two named
timers, and `tests/infra/monitoring-sources.test.ts` holds M6 listing
the new code.
