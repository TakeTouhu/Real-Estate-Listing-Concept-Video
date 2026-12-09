# API Changes — PT-13a1

One email send has a deadline of 30 seconds (ADR-0234). Production
readiness, part 2. **No migration, no dependency, no setting and no
customer-visible text.** ADR-0234 records the product owner's answer
to Q4 of 2026-12-09: yes, 30 seconds, a timer in our code allowed in
this one place.

## HTTP

No route or answer changes. A sign-up, a verification resend, a reset
or an invitation whose email is not accepted within the deadline
answers as it already does for any email that was not accepted, with
the texts it already has; a reset answers the same for every address.

## Internal API

| Change | Where |
| --- | --- |
| `SMTP_LIMITS_MS` gains `send`, 30,000 ms, checked with the library's four limits, which are unchanged; `limitsMs` takes it too | `@app/storage/smtp` `smtp-email-sender.ts` |
| Each send passes `signal: AbortSignal.timeout(limits.send)` to the library, armed as the send starts and covering it through the server's answer to the email | the same |
| `smtpFailureCode` answers `SMTP_SEND_DEADLINE` for the library's code `EABORT`, by the code alone | the same |
| M6 lists `SMTP_SEND_DEADLINE` as an outage | `infra/policy/monitoring.json` |
| The scheduler guard allows that file's one `AbortSignal.timeout` by name, beside `http.ts`'s `setTimeout` | `packages/video-providers/src/fal/queue-status-dormancy.test.ts` |

A send ended by the deadline rejects with `PROVIDER_ERROR`, "The email
was not accepted for delivery (SMTP_SEND_DEADLINE)", and
`details.smtpCode` `SMTP_SEND_DEADLINE`, as every failed send names its
code (ADR-0166 Decision 4). Nothing is tried again.

## Logs

The web app's existing `warn` line, component `email`, "An email was
not accepted for delivery", carries `code: "SMTP_SEND_DEADLINE"` for
such a send (ADR-0168 Decision 3), and the caller's own line logs
`PROVIDER_ERROR`, as for any failed send. M6 counts it as an outage.
No line names an address, server reply or message.

## Tests and CI

`packages/storage/src/smtp/smtp-email-sender.test.ts`, run in
`verify`: a local stand-in server that takes the email and trickles
its answer, a line every 50 ms that keeps resetting a 300 ms idle
limit, is ended at a 1.5 s deadline with `SMTP_SEND_DEADLINE`, and the
email is not sent again; one that never finishes its greeting is ended
at a 400 ms deadline. The five limits are pinned; `EABORT` is read by
code and never by text; an out-of-range `send` is refused; the source
keeps the `signal`. The guard test names the two
allowed timers; `tests/infra/monitoring-sources.test.ts` holds M6's
list. No mail leaves the machine. No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component), OpenAPI (no
route changes), `CHANGELOG.md` (no entry for this plan's PRs).
