# API Changes — PT-8d

`production-mode` migrates with the image (ADR-0192 Decision 6,
"Built in PT-8d", which amends ADR-0178 Decision 8). Production
readiness, part 2. **No route, request, response, stored value,
setting, image or migration changes.** What changes is the
`production-mode` CI job and the stand-in guard. Still 9 checks.

## The job

- **Builds the migration image** after the web image, with the same
  guarded command as `migrate-image`, as `vtavision-migrate:ci`.
- **Writes `migrate.env`** in the step that writes `web.env`, from the
  same values: one line, `DATABASE_URL`, the web app's own address of
  the database, `db.rd11.test` on the internal network. It is written
  under the step's `umask 077`, never derived by reading `web.env` and
  never printed.
- **"Apply the migrations from their image"** (5 minutes) replaces
  "Apply the migrations and make the bucket from the runner". It runs
  the image three times in the foreground, as `migrate`, on `rd11-int`
  alone, with `--read-only --cap-drop ALL --security-opt
  no-new-privileges --env-file "$dir/migrate.env"`. Each run's exit
  status is kept, and its log is printed only once `grep -qFf
  "$dir/all-values"` finds no value of this run in it; a log that
  holds one, or that `grep` cannot read, is withheld and fails the
  step. The log is printed before the container is removed with
  `docker rm`, so a run that never made its container still shows
  Docker's reason:
  - the first, by default, must exit 0 and print "`<N>` migrations
    found in prisma/migrations", N being the number of migration
    folders in the checkout, exactly N "Applying migration" lines and
    "All migrations have been successfully applied.";
  - the second, by default, must exit 0 and print "No pending
    migrations to apply.";
  - the third, `migrate status --schema /app/prisma/schema.prisma`,
    must exit 0.
- **"Make the bucket"** (2 minutes) is the emulator call as before.
- `runner.env` keeps its `DATABASE_URL` for the browser spec's own
  reads. Nothing on the runner migrates. "Stop the stand-ins" also
  removes a `migrate` container a failed step left behind.

## What Prisma's log names

The host and the database, never the password: `Datasource "db":
PostgreSQL database "rd11", schema "public" at "db.rd11.test:5432"`.
None of these is on the job's list of values (its secrets, the client
address it sends, the typed and the spoofed addresses), so the check
passes. If one were listed, the log would be withheld and the step
would fail: measured with the host's name added to a copy of the list.
That failure is intended; no name was changed to avoid it.

## The guard

`tests/container-images.test.ts`:

- `STAND_IN_JOBS` builds `packages/database/Dockerfile` beside the web
  image's file.
- Each listed run names its own start, `docker run -d` or `docker run`,
  so a foreground run can be listed; the three runs of the image are
  held word for word.
- `vtavision-migrate:ci` runs only in the foreground, its words after
  the image being exactly one of three, spelled whole with their
  redirect (`MIGRATE_RESTS`). Every other run must now be detached, as
  every one already was. `RUN_FLAGS` gains no `--rm`: `docker rm` was
  already one of the job's commands. `--entrypoint` stays banned.
- A new suite holds the step's order (the stand-ins, the migrations,
  the bucket, the web app), that nothing else migrates (the job runs
  `@app/database` only for `db:generate`), the two tags built, the
  migrate step word for word, and `migrate.env`'s line as `web.env`'s
  own, compared by booleans so no address is ever printed. No other
  step names one of the three logs or asks Docker for the `migrate`
  container's log.
- The step checks the number of migrations, not which ones: an image
  with as many migrations as the checkout but other ones is caught by
  `migrate-image`'s comparison by path and SHA-256.

## Not changed

The `migrate-image` job, the image and its Dockerfile, ADR-0192 and
every other ADR. Nothing deploys or pushes the image; the production
job is PT-10's.
