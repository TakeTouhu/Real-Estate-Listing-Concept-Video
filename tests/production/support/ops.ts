import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProductionRun } from "./run";

/**
 * The operator command through the ops image as built (PT-9c1, ADR-0206
 * Decision 4), as the job's CI-only role: the job writes that role's address
 * to `ops.env` in its own folder, which Docker alone reads. A run's output is
 * returned only once it holds none of the values the job and the browser
 * listed, and it is never printed.
 */

/** The one argument list before the image: confined, on the internal network alone. */
const CONFINED = "run --rm --network rd11-int --read-only --cap-drop ALL --security-opt no-new-privileges".split(" ");

/**
 * Docker's arguments for one run of the ops image with the command's own `options`, and this run's authority by the
 * one name the ops role's address gives Prisma as `sslcert` (PT-11b2).
 */
export function opsArguments(run: ProductionRun, options: readonly string[]): string[] {
  const authority = ["-v", `${join(run.folder, "ca.pem")}:/run/rd11/ca.pem:ro`];
  return [...CONFINED, "--env-file", join(run.folder, "ops.env"), ...authority, "vtavision-ops:ci", ...options];
}

export interface OpsRun {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

/** Gives `organization` a Premium plan from `starts` under `contract`, as an operator does, through the image. */
export async function provisionThroughImage(
  run: ProductionRun,
  organization: string,
  starts: string,
  contract: string,
): Promise<OpsRun> {
  const options = [
    ...["--organization", organization, "--plan", "premium", "--starts", starts],
    ...["--contract", contract, "--operator", "Browser test", "--reason", "Browser test"],
  ];
  const ran = await new Promise<OpsRun>((resolve, reject) => {
    execFile("docker", opsArguments(run, options), (error, out, err) => {
      const code = error === null ? 0 : error.code;
      // A process that ran, Docker's own exit 125 included, gives a number and is checked below; a spawn failure
      // or a signal does not.
      if (typeof code === "number") resolve({ code, out, err });
      else reject(new Error("Docker did not run the ops image"));
    });
  });
  const listed = (file: string): string[] => readFileSync(join(run.folder, file), "utf8").split("\n").filter(Boolean);
  const job = listed("all-values");
  if (job.length === 0) throw new Error("The job listed no value");
  if ([...job, ...listed("browser-values")].some((value) => `${ran.out}${ran.err}`.includes(value))) {
    throw new Error("A run of the ops image printed a listed value: withheld");
  }
  return ran;
}
