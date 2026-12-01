# API Changes — PT-2b

An upload's rejected or quarantined original is not kept (ADR-0196,
Q17). Production readiness, part 2, the third launch-gate milestone.
**No migration**, no setting, no new route and no response shape
change.

## What changes

- **`POST /api/assets/{assetId}/complete`**, when it ends a photo
  `REJECTED` (over the size limit, a type not allowed, an image too
  small or too large) or `QUARANTINED`, now deletes the photo's
  `original.bin` after writing the status. The answer is unchanged: the
  same status code and body as before.
- **A delete that fails changes no answer.** The photo is still
  returned `REJECTED` or `QUARANTINED`, never a 500. The web app logs
  one `ERROR` line, component `assets`, message "An upload's refused
  original could not be deleted", with `code` `ORIGINAL_NOT_DELETED`
  and the `assetId`, and nothing else: no key, no storage error.
- **Audit metadata.** `asset.rejected` is `{ reason, originalDeleted }`
  and `asset.quarantined`, which had none, is `{ originalDeleted }`:
  `true` when the original was deleted, `false` when the delete failed.
- **Unchanged:** a `READY` photo's original, a `FAILED` photo's
  original (Owner call 2(b)), every file of a photo rejected in
  analysis review (`POST …/analysis/reject`; Owner call 2(a)), the
  link, retry, download and storage `PUT` routes, the plan gate
  (ADR-0194) and the stored sizes (ADR-0195).
- **Storage permission.** The web identity now deletes objects on
  every quarantine and upload rejection; PT-10's least-privilege
  accounts must grant it `storage.objects.delete`.

## Tests

- `packages/domain/src/property/property.test.ts`, "upload-rejected
  and quarantined originals are not kept": each rejection reason and a
  quarantine delete the original, with the row already refused when
  the delete is asked, and audit `originalDeleted: true`; `READY`, a
  scanner's `FAILED` and a processing `FAILED` keep it; a failed delete
  still returns the photo, audits `false` and logs the code and the id
  with no key; a refusal that loses to a deletion deletes nothing.
- `packages/storage/src/media-pipeline.integration.test.ts`: with real
  images and the local store, a `READY` photo's original exists and a
  quarantined one's does not.
- `tests/production/sign-up-to-storage.spec.ts`: in the bucket, each
  `READY` photo keeps `original.bin` and the flagged file keeps no
  object, asserted where the count was printed;
  `tests/container-images.test.ts` now holds that the browser's files
  print nothing.
