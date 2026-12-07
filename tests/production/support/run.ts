import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { mailpitApiPort } from "../../email/smtp";
import { emulatorEndpoint } from "../../storage/emulator";

/**
 * The runner's side of the production-mode job (ADR-0178): the app's address
 * behind the TLS front, and what the job's settings step wrote to
 * `runner.env` for the reads of Mailpit and the emulator, all on this
 * machine. None is printed; one missing fails first. Each value the browser
 * uses is listed in the job's own private folder, so the job can check the
 * server's log for it. The spec reaches the database only through the ops
 * image (PT-9c1), so it reads no address of it.
 */
export const APP_BASE_URL = "https://app.rd11.test:8443";

export interface ProductionRun {
  readonly bucket: string;
  readonly storageEndpoint: string;
  readonly mailpitApiPort: number;
  /** The job's own folder, `rd11` in the runner's temporary folder, which only the runner's user reads. */
  readonly folder: string;
  /** `browser-values` in that folder. */
  readonly valuesFile: string;
  /** `signed-in.json` in that folder: the browser's signed-in state, which the ClamAV outage's runs load (PT-11b7). */
  readonly signedInFile: string;
  /** `scanner-outage.json` in that folder: the photo uploaded during the ClamAV outage, for the run after it. */
  readonly outagePhotoFile: string;
}

export function productionRun(source: NodeJS.ProcessEnv = process.env): ProductionRun {
  const { BUCKET: bucket, RUNNER_TEMP: temporary } = source;
  if (bucket === undefined || temporary === undefined) {
    throw new Error("Run in the production-mode job with runner.env: BUCKET or RUNNER_TEMP is unset");
  }
  const folder = join(temporary, "rd11");
  const valuesFile = join(folder, "browser-values");
  const signedInFile = join(folder, "signed-in.json");
  const outagePhotoFile = join(folder, "scanner-outage.json");
  const endpoints = { storageEndpoint: emulatorEndpoint(), mailpitApiPort: mailpitApiPort() };
  return { bucket, ...endpoints, folder, valuesFile, signedInFile, outagePhotoFile };
}

/** Lists a value the browser uses, one per line and never printed, for the job's check of the server's log. */
export function listValue(run: ProductionRun, value: string | null | undefined): void {
  if (value) appendFileSync(run.valuesFile, `${value}\n`, { mode: 0o600 });
}

/** An object's bytes, read straight from the emulator's http port. */
export async function emulatorBytes(run: ProductionRun, name: string): Promise<Buffer> {
  const path = `/storage/v1/b/${run.bucket}/o/${encodeURIComponent(name)}?alt=media`;
  const response = await fetch(`${run.storageEndpoint}${path}`);
  if (response.status !== 200) throw new Error(`The emulator did not read an object (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}
