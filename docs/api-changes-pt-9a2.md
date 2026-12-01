# API Changes — PT-9a2

The operator command `provision-subscription` says how a run ended
(ADR-0205 Decisions 2, 3 and 4, its "Built in PT-9a2" section). No
ADR of its own, no migration, no route, no permission, no page and no
setting changes. The repository keeps no OpenAPI file; this summary
is the change record.

## Exit codes

| Code | Meaning | Printed |
| --- | --- | --- |
| 0 | The organization has this plan afterwards | The receipt, as before |
| 1 | Refused | The refusal, as before |
| 2 | The arguments are unusable | As PT-9a1 left it |
| 3 | Not completed: the run threw | `Not completed (<code>): whether anything was written is not known. Run it again with the same arguments: a replay writes nothing.` |
| 4 | Not started: the job's configuration is refused | `Not started: <NAME> <reason>. Nothing was written; the job's configuration must change before it is run again.` |

Before, a run that threw exited 1, the same code as "refused", and
Node.js printed the error's stack and message, which named the
database host.

## Exit 3 and the reduced code

What the run throws is never printed: not its message, not its stack.
`<code>` is the first of the error's `errorCode` (Prisma's
initialization errors, such as `P1001`), its `.code` (Prisma's known
request errors, such as `P2024`), its class name if that is letters
only (any object's class, not only an `Error`'s), or `UNKNOWN` (a
thrown string, for one). Not decided by the
ADR, and chosen here: an `errorCode` or `.code` is taken only if it is
text of 1 to 64 letters, digits and `_`, so it cannot carry an
address or a sentence; any other is passed over for the next.

The receipt or refusal is printed first, then the database client is
let go. If letting it go fails, the result's exit code stands and one
line is added: `Disconnect failed (<code>); the result above stands.`
A run that threw has its "Not completed" line as its result, so it
stays exit 3, with that line added after it: this is how PT-9a2 reads
the ADR's "before a result, it is exit 3", since the result is always
printed before the client is let go (`TODO.md` asks the CTO to
confirm). A database client that cannot even be made counts as a run
that threw.

## Exit 4: the start check

After the arguments are read (exit 2 comes first) and before any
database client exists, the command refuses to start, one line per
problem:

- where `NODE_ENV` is `production`, a non-empty `NODE_DEBUG`,
  `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_OPTIONS`, `NODE_USE_SYSTEM_CA`
  or `OPENSSL_CONF`, with the web app's own message, for example
  `Not started: NODE_OPTIONS must not be set in production: Node.js
  would take command-line options from it, some of which widen what
  it trusts. Nothing was written; …`;
- whatever `NODE_ENV` is, a `DATABASE_URL` that is unset, empty or
  blank: `Not started: DATABASE_URL is not set. Nothing was written;
  …`.

No value is repeated. As ADR-0205 Decision 4 says, this is a
misconfiguration check, not a control. A development run through
`pnpm --filter @app/ops provision-subscription` needs `DATABASE_URL`
in its environment, as `docs/local-setup.md` already says.

## Code

- `packages/shared/src/env.ts`: `trustWideningProblems(env)`, with
  the types `TrustWideningSetting` and `TrustWideningProblem`, holds
  the five-name rule moved verbatim out of `serverEnvSchema`, which
  now calls it. The web app's refusals and messages are unchanged.
- `apps/ops/src/provision-subscription.ts`: `notCompleted`,
  `disconnectFailed`, `startProblems` and `provisionAndReport`.
- `apps/ops/src/bin/provision-subscription.ts`: the start check, then
  the run through `provisionAndReport`.
- `apps/ops/package.json`: `@app/shared` as a workspace dependency
  (`pnpm-lock.yaml`: its importer entry only).
- `packages/database/src/subscription-repository.ts`: the audit insert
  selects only `id`. Nothing read the returned row, so no behaviour
  changes; the job's role then needs to read only `audit_logs.id`
  (inferred; proved in PT-9c1).

## Tests

- `apps/ops/src/provision-subscription.test.ts`: `notCompleted` for an
  `errorCode`, a `.code`, both, codes not so shaped, a class name with
  and without a digit, a thrown string and other values, and a
  throwing getter; `disconnectFailed`; `provisionAndReport` for each
  result, a run that throws or rejects, and a failed disconnect after
  a receipt, a refusal and a "Not completed"; `startProblems` for each
  of the five names in and outside production, empty values, a
  missing, empty or blank `DATABASE_URL`, and several at once. Each
  error carries a fake host and password in its message, and each
  printed line is asserted to hold neither. The command itself is run
  twice, with no `DATABASE_URL` and with `NODE_OPTIONS` in production,
  and exits 4 with the fixed line; its source is checked to run the
  start check before `getPrismaClient()`.
- `packages/shared/src/env.test.ts`: `trustWideningProblems` gives
  exactly the schema's issues; the existing tests pin the messages.
- `tests/integration/units-provisioning.db.test.ts` is unchanged and
  passes.
