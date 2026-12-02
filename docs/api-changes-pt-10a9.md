# API Changes — PT-10a9

`production-mode` runs our ClamAV image in the web container's network
namespace (ADR-0218, "Built in PT-10a9"). Production readiness, part
2. **No API change**: no route, request, response, stored value,
permission or migration changes, and no application code. What
changes is CI and its image guard. Nothing is applied, deployed or
pushed. The repository keeps no OpenAPI file; this summary is the
change record.

## The CI job

`production-mode`, one of the 12 checks:

- **Build the ClamAV image** (new step, 10 minutes): our
  `infra/clamav/Dockerfile`, with the `clamav-image` job's very build
  command and tag, `vtavision-clamav:ci`. Never pushed.
- `web.env` sets `CLAMAV_HOST=127.0.0.1` and `CLAMAV_PORT=3310`, the
  settings the web app reads today (`packages/shared/src/env.ts`),
  where it set `CLAMAV_HOST=clamav.rd11.test`.
- **Start the stand-ins** no longer runs the official ClamAV image at
  `172.30.11.13` nor waits for it; the job's `CLAMAV_IMAGE` is gone.
- **Start our clamd in the web app's network namespace** (new step, 8
  minutes): `docker run -d --name clamd --network container:web
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt
  no-new-privileges vtavision-clamav:ci`, then at most 200 tries a
  second apart for the entrypoint's "socket found", as in the
  `clamav-image` job; then no freshclam, clamd as uid 100 and gid
  101 with every process `clamav:clamav`, and the same network
  namespace as the web container.
- **Check liveness, readiness, the names and the way out**: from the
  web container, `PONG` on `127.0.0.1:3310`, and port 3310 refused on
  the web container's own address.
- **Run the browser through the front**: its uploads, the EICAR file
  among them, are now scanned by our clamd; after the spec, clamd's
  log must hold `Eicar-Test-Signature FOUND` for a stream from
  `127.0.0.1`.
- **Stop the stand-ins** prints clamd's log, then removes clamd first.

The `storage` job keeps the official ClamAV image as its service,
unchanged. No new time value: the 10 and 8 minutes and the 200 tries
are the `clamav-image` job's; the job keeps its 60 minutes.

## Tests

`tests/container-images.test.ts`: the three rules that held the
stand-in now hold our image. `production-mode` names four pinned
images, not `CLAMAV_IMAGE`; it builds four images, ours last; clamd's
run is held word for word. The ClamAV image's block reads CI's pin
from the `storage` job's `clamav:` service, and holds the new start
step whole, the job's only two ClamAV settings (the `web.env` lines),
the two port checks, the browser step's clamd log check and the stop
step's log line.
