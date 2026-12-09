# ADR-0235 — The first storage token is asked again on 429 and 503

Status: Accepted (PT-13b1, 2026-12-09). The CTO's decisions for PT-12
to PT-13c of 2026-12-09, calls C-11, C-12 and C-13 and findings F4,
F5 and F16, and the product owner's answer to Q5 of the same day. A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26. It answers the question ADR-0158 Decision 3 left
to the product owner, and adds a second counted list to the scheduler
guard of ADR-0153 Decision 3. No migration; CI still runs 13 checks.

Builds on: ADR-0156 (the adapter's client, which reads every status
itself and asks nothing twice; the token request, as this ADR decides,
is the one exception), ADR-0158 (the token: when it is asked
for, how long it is kept, and gaxios's 3 s limit on its request) and
ADR-0153 Decision 3 (the guard reads every app's and package's
sources as text, comments included, and skips test files).

## Context

The adapter asks Cloud Run's metadata server for its token once, and
never again on failure (ADR-0158 Decision 3). Google says the server
routinely answers `503` and `429`, that a `503` passes within a few
seconds, and advises asking again after a wait. Until now a request
that needed a first token during such an answer failed with
`STORAGE_CREDENTIAL_UNAVAILABLE`.

gaxios 7.3.1, as installed, asks a request again by itself when the
request carries a retry option: it waits with a timer of its own
(`build/cjs/src/retry.js`), then sends the same request again. The
approved plan counts a wait inside a request as a timer in our code,
and the CTO did not reclassify it (C-11), so it needed the product
owner's own yes.

## Decision 1 — The owner's answer of 2026-12-09 (Q5)

Q5 was asked on a card of its own (C-16): when the metadata server
answers `429` or `503` for the first token, may it be asked again up to
3 times, waiting about 0.1, 0.5 and 1.5 seconds? On 2026-12-09 at
01:41:47Z the product owner tapped "はい": yes, these numbers. The
alternatives not taken: once more with no wait, and no, with the risk
accepted for G3. The answer covers this one request only.

## Decision 2 — What is asked again, and how

The token's request gives gaxios a retry option. Its values are
constants in `access-token.ts`, not settings:

- **Statuses.** `429` and `503` alone. The request's own status check
  fails only on those two, and the option names only those two, so
  every other answer is read once, as before.
- **Count.** `GOOGLE_CLOUD_STORAGE_TOKEN_RETRIES`, 3.
- **Waits.** gaxios's own: the first is
  `GOOGLE_CLOUD_STORAGE_TOKEN_RETRY_FIRST_WAIT_MS`, 100 ms; each later
  one follows its doubling rule, set explicitly to its default factor
  of 2, which gives about 0.5 and 1.5 s. No total or largest wait is
  set, as gaxios has none by default. No wait function of ours is given.
- **No answer.** A try that gets no answer (a timeout, a cut
  connection, nothing listening) is never asked again.
- **Only `GET`**, the token request's method.

A busy answer still yields no token once the count is spent, and the
request fails with `STORAGE_CREDENTIAL_UNAVAILABLE` as before. Nothing
of a failure is kept, and the next request asks afresh.

## Decision 3 — Who is asked again (C-12, F5, F16)

- **A request with no usable token.** That is the first token, or one
  asked after the held token ended or was dropped after a `401`.
- **A renewal is asked once.** While the held token lasts, a renewal
  that fails sends the held token, as ADR-0158 Decision 3 says.
- **A caller joins the ask in flight** and takes its answer. A caller
  with no usable token that joins a renewal already in flight, asked
  once, gets no retry (F16). It is rare, as the held token must end,
  or be dropped after a `401`, while its own renewal is in flight; this
  is stated, not coded.
- **The count is the caller's.** `metadataAccessToken` takes it as an
  option, `retries`, defaulting to Q5's count. Every view the adapter
  builds passes no count, so takes the default; only the probe passes
  0, so each of its checks measures one ask. The TK checks' own
  questions to the metadata server are unchanged and asked once.
- **Nothing else is asked again.** Every store request is still sent
  once (ADR-0156), and readiness's question is one store request.

## Decision 4 — The timing, stated honestly (C-13, F4)

gaxios arms its 3 s limit on the first try. A try that starts before
that limit ends shares what is left of it; a try that starts after it
ended gets a full 3 s of its own (`build/cjs/src/gaxios.js`, where a
retry joins the first signal while it has not fired, and replaces it
once it has). So a server that answers busy slowly gets fewer tries
than one that answers at once, and the longest a request can wait for
a first token is about 14 s, against 3 s before. ADR-0158 Decision 4's
bound for a question that needs a first token grows by the same
amount. Every request waiting on the ask waits with it, as before.

## Decision 5 — Named in the guard (C-11)

The scheduler guard
(`packages/video-providers/src/fal/queue-status-dormancy.test.ts`)
gains a second counted list, beside its timers: the names
`retryConfig` and `retryBackoff`, counted in every app's and package's
sources, comments included. Exactly one is allowed:
`packages/storage/src/google-cloud-storage/access-token.ts:
retryConfig x1`. A second use there, any use elsewhere, or any
`retryBackoff` at all fails it. gaxios's own timer is in
`node_modules`, which the guard does not read; the option that turns
it on is what the guard counts.

## Considered and not done

- **A wait of our own.** It would be a timer the guard counts by name,
  and gaxios keeps the same wait.
- **Asking again on no answer.** It would lengthen a request without a
  server's word that it is busy.
- **Settings for the count or waits.** The owner gave one set of
  numbers; tests pass 0 through the option.

## Consequences

- A busy metadata server costs a request seconds instead of failing
  it. Within Cloud Run's 300 s request limit.
- Readiness, or a first-deployment check through the adapter's views,
  that needs a first token waits for the same asks; its own request
  is asked once (`TODO.md`, "Open in PT-13b1", ticked with the CTO's
  call of 2026-12-09).

## Tests

`packages/storage/src/google-cloud-storage/google-cloud-storage.test.ts`,
against local stand-ins on `127.0.0.1`; no metadata server or Google
endpoint is reached and no credential is used. A `503` then a token
gives the token; three `429`s then a token give it on the fourth ask,
after waits of about 0.1, 0.5 and 1.5 s; four busy answers give none,
and the next request asks again; `500`, `502`, `504`, `408`, `404`,
`403`, a cut connection and a port where nothing listens are each asked
once; a count of 0 asks once. A `503` answered at about 1 s leaves the
next try only the rest of the first limit, so a silent server ends the
request at about 3 s. A `503` answered at about 2.2 s is followed by a
1.5 s wait, so the next try starts after the first limit ended and
takes a token answered 2 s later. The probe, against a busy stand-in,
asks once (`probe/probe.test.ts`). The guard test holds the one named
use.
