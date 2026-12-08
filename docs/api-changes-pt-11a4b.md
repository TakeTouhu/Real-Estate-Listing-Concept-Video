# API Changes — PT-11a4b

The token checks on the emulator: TK1 to TK4, the token facts in
`access-token.ts` and the metadata stand-in's email path, which
PT-11a4 left at its named seam. Production readiness, part 2. **No
HTTP API change**: no route, request, response, stored value, audit
entry, application permission or migration changes. Besides their unit
tests, only `tests/storage/first-deployment.gcs.test.ts` runs the
checks, in CI's `storage` job; no entry, image or job runs them yet.
The repository keeps no OpenAPI file; this summary is the change
record.

Package interfaces:

- `@app/storage/google-cloud-storage`'s `access-token.ts` (not its
  `index.ts`): `metadataTokenFacts(http, origin)` asks the metadata
  server for a token and for the default account's `scopes`, as the
  token is asked (`Metadata-Flavor: Google`, the token request's own
  3-second limit, C-16), and returns `expiresInSeconds` and the scopes
  as `TOKEN_SCOPE_WORDS` (`devstorage.read_write`,
  `devstorage.full_control`, `cloud-platform`, `other`), `null` when
  that path is not answered; `null` when no token is had.
  `metadataAccountIs(http, origin, name)` asks the account's `email`
  and says whether its part before the last `@` is `name`; `null` when
  not answered. Neither keeps a transport error, and the token and the
  email never leave them. New types: `TokenFacts`, `TokenScopeWord`.
- `@app/storage/google-cloud-storage/probe`: `GoogleCloudStorageProbe`
  gains `tokenFacts()` and `accountIs(name)`, which call those two on
  the constant `METADATA_SERVER_ORIGIN`, through the probe's own
  client, on Google's origin alone: off it they return `null` and send
  nothing. The subpath exports the two types.
- `apps/ops/src/first-deployment/checks.ts`: `TK1`, `TK2`, `TK3`,
  `TK4`, `WEB_ACCOUNT` (`vtv-web-run`), `RESOLVER_FILE`
  (`/etc/resolv.conf`) and `resolverFacts`. `FIRST_DEPLOYMENT_CHECKS`
  lists twenty-seven: TK1 to TK4 after SR4 and before CL1, plan
  section 4's order. `runner.ts` is unchanged and stays the one
  production file of the folder that names the probe's subpath.
- `tests/production/metadata-server.mjs`: the email path, asked with
  `Metadata-Flavor: Google`, answers `200` with `vtv-web-run@rd11.test`;
  every other path but the token's still answers `404`. Once it
  listens it logs `{"listening":true}`, which its test waits for.

One guard grows: `google-cloud-storage.test.ts` requires that only
`access-token.ts` and `probe.ts` name the two new functions. A new
test, `tests/production/metadata-server.test.ts`, runs the stand-in on
a port of the machine. No `CHANGELOG.md` entry, as for the other PT
milestones. CI still runs 12 checks.
