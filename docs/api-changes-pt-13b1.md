# API Changes — PT-13b1

The first storage token is asked again on 429 and 503 (ADR-0235).
Production readiness, part 2. **No migration, no dependency, no setting
and no customer-visible text.** ADR-0235 records the product owner's
answer to Q5 of 2026-12-09: yes, up to 3 times after gaxios's own
waits, a timer in our code allowed in this one place.

## HTTP

No route or answer changes. A request that needs a first storage token
while the metadata server answers busy may now take longer and then
succeed; one that still gets no token fails as before.

## Internal API

| Change | Where |
| --- | --- |
| `GOOGLE_CLOUD_STORAGE_TOKEN_RETRIES` (3) and `GOOGLE_CLOUD_STORAGE_TOKEN_RETRY_FIRST_WAIT_MS` (100) | `@app/storage` `google-cloud-storage/access-token.ts` |
| `metadataAccessToken` takes an optional fourth argument, `{ retries }`, defaulting to the count above | the same |
| The token request fails on `429` and `503` alone and gives gaxios a retry option for those two statuses, with no retry on no answer; with no usable token held it may ask again up to the count, and a renewal while the held token lasts asks once | the same |
| The probe passes `{ retries: 0 }` | `google-cloud-storage/probe/probe.ts` |
| The scheduler guard counts `retryConfig` and `retryBackoff`, and allows the one `retryConfig` above | `packages/video-providers/src/fal/queue-status-dormancy.test.ts` |

Neither `index.ts` exports `metadataAccessToken`, its options or the
new constants; the probe's `index.ts` still re-exports only the types
`TokenFacts` and `TokenScopeWord`. Its callers are still the adapter
and the probe alone.

## Logs

None added. A busy answer is dropped as any failed token request is;
nothing of it is kept or logged.

## Tests and CI

`google-cloud-storage.test.ts` and `probe/probe.test.ts`, run in
`verify`, against local stand-ins on `127.0.0.1`: what is asked again
and what is not, gaxios's waits, the shared first limit and a fresh
limit after it ends, and the probe's single ask. Two existing token
tests now count the asks made again. No metadata server or Google
endpoint is reached. No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component), OpenAPI (no
route changes), `CHANGELOG.md` (no entry for this plan's PRs).
