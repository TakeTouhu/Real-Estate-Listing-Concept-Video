"use client";

import { useCallback, useRef, useState } from "react";

type UploadState = "queued" | "uploading" | "processing" | "done" | "error";

interface UploadItem {
  readonly localId: string;
  readonly filename: string;
  /** The chosen file, kept so Retry can send it again to the same photo. */
  readonly file: File;
  state: UploadState;
  progress: number;
  assetId?: string;
  status?: string;
  message?: string;
  /** The bytes are stored and the check was refused before it read them, so Retry checks them again. */
  stored?: boolean;
  /** The server failed the photo and did not keep its file, so Retry sends it again (ADR-0211). */
  sendAgain?: boolean;
}

interface Props {
  readonly organizationId: string;
  readonly propertyId: string;
  readonly remainingSlots: number;
  /** Why the server would refuse any upload now, as the page read it (PT-5c); the server still refuses on its own. */
  readonly blocked: "NO_PLAN" | "STORAGE_FULL" | null;
}

/**
 * The server's own refusals, word for word (`NO_PLAN_UPLOAD_MESSAGE`, ADR-0194; `STORAGE_FULL_UPLOAD_MESSAGE`,
 * ADR-0200): this client module does not import the domain, and a test holds the two equal.
 */
export const UPLOAD_BLOCKED_MESSAGES: Readonly<Record<NonNullable<Props["blocked"]>, string>> = {
  NO_PLAN:
    "This organization has no plan yet, so photos cannot be uploaded. VTaVision sets it up when your contract starts.",
  STORAGE_FULL: "This photo would take the organization past its storage limit, so it was not uploaded.",
};

/** PUT the file to the signed URL with real progress via XHR. */
function putWithProgress(
  url: string,
  file: File,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Upload failed with status ${xhr.status}`));
    });
    xhr.addEventListener("error", () => reject(new Error("Network error during upload")));
    xhr.send(file);
  });
}

export function UploadPanel({ organizationId, propertyId, remainingSlots, blocked }: Props) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const patch = useCallback((localId: string, changes: Partial<UploadItem>) => {
    setItems((prev) =>
      prev.map((item) => (item.localId === localId ? { ...item, ...changes } : item)),
    );
  }, []);

  /** Sends the file to the signed URL, then asks the server to check and process the stored bytes. */
  const sendAndComplete = useCallback(
    async (localId: string, assetId: string, uploadUrl: string | null, file: File) => {
      if (uploadUrl !== null) {
        patch(localId, { state: "uploading", progress: 0 });
        await putWithProgress(uploadUrl, file, (fraction) =>
          patch(localId, { progress: Math.round(fraction * 100) }),
        );
      }
      patch(localId, { state: "processing", progress: 100 });
      const completeRes = await fetch(`/api/assets/${assetId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      const completeJson = (await completeRes.json()) as {
        readonly status?: string;
        readonly failureReason?: string | null;
        readonly sendAgain?: boolean;
        readonly error?: { readonly message?: string; readonly details?: { readonly reason?: string } };
      };
      if (!completeRes.ok) {
        // A rate limit (ADR-0173), or an organization with no plan (ADR-0194), refuses the check before the server
        // reads the stored bytes.
        const unread = completeRes.status === 429 || completeJson?.error?.details?.reason === "NO_PLAN";
        patch(localId, { stored: unread });
        throw new Error(completeJson?.error?.message ?? "Processing failed");
      }

      const status = completeJson.status as string;
      patch(localId, {
        state: status === "READY" ? "done" : "error",
        status,
        message: completeJson.failureReason ?? undefined,
        stored: false,
        sendAgain: completeJson.sendAgain === true,
      });
    },
    [organizationId, patch],
  );

  /** A failure before the server judged the stored bytes: no status, so Retry sends the file again. */
  const failed = useCallback(
    (localId: string, error: unknown, fallback: string) =>
      patch(localId, {
        state: "error",
        status: undefined,
        message: error instanceof Error ? error.message : fallback,
      }),
    [patch],
  );

  /**
   * The links are asked for one at a time, each once the one before has answered (ADR-0200): the server admits
   * each against the storage cap under the organization's lock, so files chosen together do not all wait on it at
   * once. The sending and the checks that follow may overlap.
   */
  const links = useRef<Promise<unknown>>(Promise.resolve());

  const uploadOne = useCallback(
    async (item: UploadItem) => {
      try {
        const asked = links.current.then(async () => {
          patch(item.localId, { state: "uploading", progress: 0 });
          const res = await fetch(`/api/properties/${propertyId}/assets/upload-url`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ organizationId, filename: item.file.name, sizeBytes: item.file.size }),
          });
          return { urlRes: res, urlJson: await res.json() };
        });
        links.current = asked.catch(() => undefined);
        const { urlRes, urlJson } = await asked;
        if (!urlRes.ok) throw new Error(urlJson?.error?.message ?? "Could not start upload");

        const assetId = urlJson.assetId as string;
        patch(item.localId, { assetId });
        await sendAndComplete(item.localId, assetId, urlJson.uploadUrl as string, item.file);
      } catch (error) {
        failed(item.localId, error, "Upload failed");
      }
    },
    [organizationId, propertyId, patch, sendAndComplete, failed],
  );

  const addFiles = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0 || blocked !== null) return;
      const selected = Array.from(files).slice(0, Math.max(remainingSlots, 0));
      const created = selected.map((file, index) => ({
        localId: `${Date.now()}-${index}-${file.name}`,
        filename: file.name,
        file,
        state: "queued" as UploadState,
        progress: 0,
      }));
      setItems((prev) => [...prev, ...created]);
      created.forEach((item) => void uploadOne(item));
    },
    [remainingSlots, blocked, uploadOne],
  );

  /**
   * Tries the same photo again, never a new one. A photo the server failed
   * after storing its bytes, or whose check a rate limit refused, is checked
   * again from those bytes; one whose bytes never arrived is given a new
   * upload link for the same photo and sent the kept file. The server refuses
   * a failed photo where the Property has no place left for it (ADR-0165).
   * A photo whose image could not be processed kept no file on the server, so
   * it is given a new link and sent the kept file too (ADR-0211).
   */
  const retry = useCallback(
    async (item: UploadItem) => {
      const assetId = item.assetId;
      if (!assetId) return;
      patch(item.localId, { state: "queued", message: undefined, progress: 0 });
      try {
        let uploadUrl: string | null = null;
        const checkAgain = item.stored === true || (item.status === "FAILED" && item.sendAgain !== true);
        if (!checkAgain) {
          const res = await fetch(`/api/assets/${assetId}/retry`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ organizationId }),
          });
          const json = await res.json();
          if (!res.ok) throw new Error(json?.error?.message ?? "Retry failed");
          uploadUrl = json.uploadUrl as string;
        }
        await sendAndComplete(item.localId, assetId, uploadUrl, item.file);
      } catch (error) {
        failed(item.localId, error, "Retry failed");
      }
    },
    [organizationId, patch, sendAndComplete, failed],
  );

  return (
    <div className="card">
      <h2>Upload photos</h2>
      <p className="muted">
        JPEG, PNG, or WebP. Up to {remainingSlots} more photo{remainingSlots === 1 ? "" : "s"} for
        this property. You must own or have licensed every photo you upload.
      </p>

      <div
        className={dragging ? "dropzone dragging" : "dropzone"}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          addFiles(event.dataTransfer.files);
        }}
      >
        <p>Drag photos here, or</p>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={remainingSlots <= 0 || blocked !== null}
          aria-describedby={blocked === null ? undefined : "upload-blocked"}
        >
          Choose files
        </button>
        {blocked === null ? null : (
          <p className="status-bad" id="upload-blocked">
            {UPLOAD_BLOCKED_MESSAGES[blocked]}
          </p>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />
      </div>

      {items.length > 0 ? (
        <ul className="upload-list">
          {items.map((item) => (
            <li key={item.localId}>
              <div className="upload-row">
                <span className="upload-name">{item.filename}</span>
                <span className={item.state === "error" ? "status-bad" : "muted"}>
                  {item.state === "uploading"
                    ? `${item.progress}%`
                    : item.state === "processing"
                      ? "processing…"
                      : item.state === "done"
                        ? "ready"
                        : item.state === "error"
                          ? (item.status ?? "failed")
                          : "queued"}
                </span>
              </div>
              <progress max={100} value={item.state === "done" ? 100 : item.progress} />
              {item.message ? <p className="status-bad">{item.message}</p> : null}
              {/* A quarantined or rejected photo is final: the server refuses to try it again. */}
              {item.state === "error" && item.assetId && (item.status === undefined || item.status === "FAILED") ? (
                <button type="button" onClick={() => void retry(item)}>
                  Retry upload
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
