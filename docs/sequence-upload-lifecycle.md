# Upload Lifecycle — Sequence Diagram

Version: 1.0 (as implemented in Phase 2)
Status: Describes **implemented** behavior.

## Happy path: request → upload → process → READY → preview

```mermaid
sequenceDiagram
  autonumber
  actor U as Creator (browser)
  participant W as Next.js routes
  participant AS as AssetService (domain)
  participant AZ as authorizeOrganization
  participant R as Asset repository (Prisma)
  participant S as ObjectStorage
  participant MS as MalwareScanner
  participant IP as ImageProcessor (sharp)
  participant AL as AuditLog

  U->>W: POST /api/properties/{id}/assets/upload-url<br/>{organizationId, filename, sizeBytes}
  W->>AS: requestUpload(actor, input)
  AS->>AZ: require membership + asset.upload
  AZ-->>AS: AuthContext (else FORBIDDEN)
  AS->>R: property in org? active?
  AS->>AS: check declared size + per-property count limit
  AS->>R: create asset (PENDING_UPLOAD, org-prefixed key)
  AS->>S: createSignedUploadUrl(key, 600s)
  S-->>AS: signed URL (single-purpose, expiring)
  AS->>AL: asset.upload_requested
  AS-->>W: {assetId, uploadUrl, expiresAt}
  W-->>U: signed URL only (never the storage key)

  U->>W: PUT /api/storage/upload?token=... (raw bytes, XHR progress)
  W->>W: verifyStorageToken(purpose=upload)
  Note over W: 401 if invalid, expired,<br/>tampered, or a download token
  W->>S: putObject(token.key, bytes)
  W-->>U: 200 {bytes}

  U->>W: POST /api/assets/{assetId}/complete {organizationId}
  W->>AS: completeUpload(actor, org, assetId)
  AS->>AZ: require membership + asset.upload
  AS->>S: getObject(key)
  AS->>R: status = UPLOADED, sizeBytes = actual
  AS->>AS: re-check real size vs limit
  AS->>AS: sniffMimeType(bytes) → allowlist check
  AS->>R: status = SCANNING, mimeType = sniffed
  AS->>MS: scan(bytes)
  MS-->>AS: CLEAN
  AS->>R: status = PROCESSING
  AS->>IP: process(bytes)
  IP-->>AS: normalized + thumbnail + w/h + pHash<br/>(EXIF/GPS stripped, orientation applied)
  AS->>AS: enforce min/max dimensions
  AS->>S: putObject(normalized key), putObject(thumbnail key)
  AS->>R: listWithPerceptualHash → hamming distance
  AS->>R: status = READY (keys, dims, sha256, pHash)
  AS->>AL: asset.upload_completed, asset.ready
  AS-->>W: {status: READY, duplicateOf[]}
  W-->>U: ready + duplicate hints

  U->>W: GET /api/assets/{id}/download-url?variant=thumbnail
  W->>AS: createDownloadUrl(...)
  AS->>AS: require status == READY
  AS->>S: createSignedDownloadUrl(key, 300s)
  AS->>AL: asset.download_url_issued
  AS-->>U: short-lived signed URL
  U->>W: GET /api/storage/download?token=...
  W->>W: verifyStorageToken(purpose=download)
  W-->>U: bytes (private, no-store, nosniff, sandbox CSP)
```

## Rejection, quarantine, failure, and recovery

```mermaid
sequenceDiagram
  autonumber
  actor U as Creator
  participant AS as AssetService
  participant MS as MalwareScanner
  participant IP as ImageProcessor
  participant AL as AuditLog

  U->>AS: completeUpload
  alt real bytes are not an allowed image
    AS->>AL: asset.rejected (reason)
    AS-->>U: REJECTED — "Unsupported or mismatched file type"
  else actual bytes exceed size limit
    AS->>AL: asset.rejected
    AS-->>U: REJECTED — "File exceeds the maximum size"
  else scanner reports INFECTED
    AS->>MS: scan
    AS->>AL: asset.quarantined
    AS-->>U: QUARANTINED — never downloadable
  else scanner cannot complete
    AS->>AL: asset.failed
    AS-->>U: FAILED — retryable
  else image cannot be decoded
    AS->>IP: process → throws
    AS->>AL: asset.failed
    AS-->>U: FAILED — retryable
  else dimensions outside limits
    AS->>AL: asset.rejected
    AS-->>U: REJECTED — too small / too large
  end

  Note over U,AS: Failed-upload recovery
  U->>AS: POST /api/assets/{id}/retry
  AS->>AS: allow only PENDING_UPLOAD or FAILED
  AS->>AS: reset key to original.bin, status = PENDING_UPLOAD
  AS->>AL: asset.upload_requested (retry: true)
  AS-->>U: fresh signed upload URL (same asset row — no duplicate)
```

## State machine

```mermaid
stateDiagram-v2
  [*] --> PENDING_UPLOAD : requestUpload
  PENDING_UPLOAD --> UPLOADED : completeUpload finds bytes
  UPLOADED --> SCANNING : MIME + size accepted
  UPLOADED --> REJECTED : bad type / oversize
  SCANNING --> PROCESSING : scan CLEAN
  SCANNING --> QUARANTINED : scan INFECTED
  SCANNING --> FAILED : scan could not complete
  PROCESSING --> READY : normalized + thumbnail + pHash
  PROCESSING --> REJECTED : dimensions out of range
  PROCESSING --> FAILED : decode error
  FAILED --> PENDING_UPLOAD : retryUpload
  READY --> DELETION_PENDING : requestDeletion / property delete
  QUARANTINED --> DELETION_PENDING : requestDeletion
  REJECTED --> DELETION_PENDING : requestDeletion
  DELETION_PENDING --> DELETED : retention job (not implemented, Phase 7)
  READY --> [*]
  DELETED --> [*]
```

`READY`, `QUARANTINED`, `REJECTED`, `FAILED`, and `DELETED` are treated as
terminal by `isTerminalAssetStatus`. `PENDING_UPLOAD`, `UPLOADED`, `SCANNING`,
`PROCESSING`, and `READY` occupy a slot against the per-property file count.

> **Implementation note.** Steps 3–5 (scan, normalize, hash) currently run
> inline inside the `complete` request. Moving them onto the async worker is a
> tracked follow-up for Phase 4 (`docs/decisions/TODO.md`).

## Amended in PT-2b — a refused upload's original is deleted

*Since PT-2b (ADR-0196), each `REJECTED` and `QUARANTINED` branch of
the completion diagram above deletes the photo's `original.bin` after
the status is written and before the audit, which records
`originalDeleted`. A failed delete still returns the photo and logs the
code `ORIGINAL_NOT_DELETED` with the asset's id. The `FAILED` branches
keep the original.*

## Amended in PT-2c2 — one upload link, one write

*Since PT-2c2 (ADR-0197), the `PUT` step of the happy path reads the
photo's row before it writes, and writes create-only. A retry deletes
the stored original before it signs its link.*

```mermaid
sequenceDiagram
  autonumber
  actor U as Creator (browser)
  participant W as PUT /api/storage/upload
  participant AS as AssetService.receiveUpload
  participant R as Asset and Property repositories
  participant S as ObjectStorage

  U->>W: PUT ?token=... (raw bytes)
  W->>W: verifyStorageToken; empty 422; over 32 MiB 413
  W->>AS: receiveUpload(token.key, bytes)
  AS->>R: row by storageKey, in the key's organization
  AS->>R: its Property
  alt no row, not PENDING_UPLOAD, deletion requested, Property deleted
    AS-->>W: NOT_WAITING
    W-->>U: 401, as an expired link
  else larger than declaredSizeBytes
    AS-->>W: LARGER_THAN_DECLARED
    W-->>U: 413
  else
    AS->>S: putObjectIfAbsent(key, bytes)
    alt an object is stored at the key
      S-->>AS: ALREADY_EXISTS (kept unchanged)
      AS-->>W: ALREADY_STORED
      W-->>U: 409
    else
      S-->>AS: CREATED
      AS-->>W: STORED
      W-->>U: 200 {bytes}
    end
  end
```

## Amended in PT-3b1 — the storage cap at the upload link

*Since PT-3b1 (ADR-0200), the "create asset" step of the happy path,
and a `FAILED` photo's retry, are admitted against the plan's storage
cap in one READ COMMITTED transaction under the organization's row
lock. The plan and the cap are read before it. A `PENDING_UPLOAD`
photo's retry is not admitted again. Completing a `FAILED` photo and
the admission at `READY` are PT-3b2's.*

```mermaid
sequenceDiagram
  autonumber
  actor U as Creator (browser)
  participant W as upload-url or retry route
  participant AS as AssetService
  participant SUB as Subscriptions and catalog
  participant DB as PostgreSQL (one transaction)
  participant S as ObjectStorage
  participant AL as AuditLog

  U->>W: POST upload-url {sizeBytes}, or POST retry
  W->>W: same origin; body; UPLOAD limit
  W->>AS: requestUpload, or retryUpload of a FAILED photo
  AS->>AS: asset.upload; Property's reach
  AS->>SUB: subscription (none: NO_PLAN)
  SUB-->>AS: plan, so cap = includedStorageBytes
  AS->>AS: declared size; 25 MiB; 20 places
  AS->>DB: BEGIN, READ COMMITTED
  AS->>DB: organizations row FOR NO KEY UPDATE
  Note over DB: a second link or FAILED retry<br/>of this organization waits here
  AS->>DB: usage read (ADR-0198)
  alt usage + declared > cap
    DB-->>AS: STORAGE_FULL, nothing written, COMMIT
    AS->>AL: asset.upload_refused {reason, propertyId, declaredSizeBytes}
    AS-->>W: VALIDATION_FAILED, reason STORAGE_FULL
    W-->>U: 422, the message, no figure
  else fits
    AS->>DB: insert PENDING_UPLOAD, or FAILED to PENDING_UPLOAD
    DB-->>AS: row, COMMIT
    AS->>S: retry only: delete stored original
    AS->>S: createSignedUploadUrl(key, 600 s)
    AS->>AL: asset.upload_requested
    AS-->>W: {assetId, uploadUrl, expiresAt}
    W-->>U: 200
  end
```

*The upload panel asks for each chosen file's link once the one before
has answered; the `PUT`s and the checks may overlap.*

## Amended in PT-3b2 — the completion admitted against the cap

*Since PT-3b2 (ADR-0201), the completion rejects bytes larger than the
declared size before its first write, admits a `FAILED` photo's first
write under the organization's lock, and admits the `READY` write at
the photo's final size, the photo's own row left out of the sum. A
`PENDING_UPLOAD` photo's first write is not admitted again: it already
counts. The admission at the link (PT-3b1) is unchanged.*

```mermaid
sequenceDiagram
  autonumber
  actor U as Creator (browser)
  participant W as complete route
  participant AS as AssetService
  participant DB as PostgreSQL
  participant S as ObjectStorage
  participant AL as AuditLog

  U->>W: POST complete
  W->>AS: completeUpload
  AS->>AS: asset.upload; reach; plan, so cap
  AS->>S: getObject(original)
  alt declared and bytes > declared
    AS->>DB: PENDING_UPLOAD or FAILED to REJECTED
    AS->>S: delete original
    AS->>AL: asset.rejected {reason, originalDeleted}
    AS-->>U: 200 REJECTED, the reason
  else a FAILED photo
    AS->>DB: lock; usage + max(declared, bytes) > cap?
    alt over the cap
      DB-->>AS: STORAGE_FULL, nothing written
      AS->>AL: asset.upload_refused {reason, propertyId, declaredSizeBytes}
      AS-->>U: 422 STORAGE_FULL, row still FAILED
    else fits
      DB-->>AS: UPLOADED
    end
  else a PENDING_UPLOAD photo
    AS->>DB: UPLOADED (already counted)
  end
  AS->>AS: size, type, scan, process
  AS->>S: put normalized, put thumbnail
  AS->>DB: BEGIN; organizations row FOR NO KEY UPDATE
  AS->>DB: still PROCESSING? (no: lost race)
  AS->>DB: usage without this photo's row
  alt usage + original + normalized + thumbnail > cap
    DB-->>AS: STORAGE_FULL, nothing written, COMMIT
    AS->>DB: PROCESSING to REJECTED, no thumbnail key
    AS->>S: delete normalized and thumbnail
    AS->>S: delete original (a failure is logged, never a 500)
    AS->>AL: asset.rejected {reason, originalDeleted, code}
    AS-->>U: 200 REJECTED, the reason, no figure
  else fits
    DB-->>AS: READY, COMMIT
    AS->>AL: asset.upload_completed, asset.ready
    AS-->>U: 200 READY
  end
```
