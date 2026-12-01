# API Changes — PT-2c1

The storage port gains a create-only write, on every store, unused yet.
Production readiness, part 2: the first half of PT-2c ("One link, one
write", the CTO's decision 1), split because the whole milestone would
pass about 500 changed lines. **No behaviour change**: no route, no
response, no setting, no migration and no audit entry changes.

## What changes

- **The web app's `ObjectStorage` port** has a new method,
  `putObjectIfAbsent(key, data)`. It stores the bytes only where no
  object is stored at the key and answers `{ kind: "CREATED" }`; where
  one is, it changes nothing and answers `{ kind: "ALREADY_EXISTS" }`.
  Of writers racing for one key, exactly one creates it (on Cloud
  Storage, by Google's documents; checked on the real bucket at PT-11).
  On the shared folder, a key that holds longer keys is refused, not
  answered `ALREADY_EXISTS`, since nothing is stored at it.
- **Google Cloud Storage** sends one media upload with
  `ifGenerationMatch=0`, as the worker's create-only write already does,
  and reads `412` as `ALREADY_EXISTS`. Every other answer is turned into
  the same codes as `putObject`'s, naming no key and no bucket.
- **The shared folder** stages the bytes and links them into place,
  which the file system refuses where the key is taken, as the worker's
  view of the same folder does.
- **The in-memory store** (`LocalObjectStorage`) checks and sets its
  map with nothing between them.
- **Nothing calls it yet.** `PUT /api/storage/upload` still calls
  `putObject`. PT-2c2 makes it write only for a waiting photo, no more
  than declared, and through this write (answering `409` where an
  object is stored), with ADR-0197.

## Tests

- `packages/storage/src/local-storage.test.ts`,
  `packages/storage/src/shared-folder-storage.test.ts`: created where
  nothing is stored; kept unchanged after a create-only write and after
  `putObject`; created again after a delete; one winner of racing
  writers; on the folder, a second store sees the object, the file is
  this user's alone, no staged file stays, a key holding longer keys is
  refused, and a bad key is refused without a path.
- `packages/storage/src/google-cloud-storage/google-cloud-storage.test.ts`:
  the one request asked, with `ifGenerationMatch=0` and the bytes; `200`
  and `412`; a refusal as its code alone; a bad key sends nothing.
- `tests/storage/google-cloud-storage.gcs.test.ts` (emulator, CI's
  `test:gcs`): the same on the emulator, eight racing writers, a missing
  bucket and a bad key.
