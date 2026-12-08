# API Changes — PT-11a6

The check image runs in `production-mode`. Production readiness,
part 2. **No HTTP API change**: no route, request, response, stored
value, audit entry, application permission or migration changes. No
package interface changes. The repository keeps no OpenAPI file; this
summary is the change record.

CI, the `production-mode` job:

- **Build the check image**: as `checks-image` builds it, under that
  step's 15 minutes.
- The emulator gains `FAKE_GCS_EXTERNAL_URL=https://storage.googleapis.com`,
  Google's origin (C-6). Measured on fake-gcs-server 1.56.1: it names
  the `mediaLink` and `selfLink` of an object's record (unset, the
  server's own address), which no code of ours reads, and an upload's
  `Location` follows the origin asked, so no answer of the web app or
  the browser should change; CI's run is the first to show it.
- **Run the check image once, as at G1**, after the server's log is
  read and before the provisioning role, under the migrations' 5
  minutes: on `rd11-int` alone with `--read-only --tmpfs /tmp
  --cap-drop ALL --security-opt no-new-privileges`, target `google`,
  `CLOUD_RUN_JOB=vtv-checks-job`, `CLOUD_RUN_EXECUTION=rd11-checks`,
  the run's bucket, and this run's authority by `NODE_EXTRA_CA_CERTS`.
  Neither stream may hold a listed value (the run's values, the
  bucket, `rd11-fake-`, the stand-in's email); the exit is 1, standard
  error empty, and each line's check, target, runtime and outcome,
  then the summary, equal `tests/production/check-image-outcomes.txt`.
  Each line's runtime is `cloud-run-job`, as C-2 reads, not the
  `other` decisions' a6 line expects; by the CTO's call of 2026-12-08
  C-2 stands, and the job tells the run from G1 (`TODO.md`).
  The metadata stand-in's lines of the run ask the token at least
  once, the email and the scopes once each, each with Google's flavor
  and no `Authorization`, and nothing else.
- "Stop the stand-ins" removes the `checks` container too.

New file: `tests/production/check-image-outcomes.txt`, the expected
table. `tests/container-images.test.ts` holds the new steps word for
word, the table against the suite's checks, and C-7's name guard. No
`CHANGELOG.md` entry, as for the other PT milestones. CI still runs
13 checks.
