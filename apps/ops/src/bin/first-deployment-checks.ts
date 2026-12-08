import { FIRST_DEPLOYMENT_CHECKS } from "../first-deployment/checks";
import { runFirstDeploymentChecks, strayFailure } from "../first-deployment/runner";

// Entry point only: the run is `../first-deployment/runner.ts`, where it is tested (ADR-0225, ADR-0227).
// Exit codes: 0 no check failed or erred, 1 otherwise or a crash, 2 refused before anything is sent.
const stray = strayFailure(process.stderr, (code) => process.exit(code));
process.on("uncaughtException", stray);
process.on("unhandledRejection", stray);
process.exitCode = await runFirstDeploymentChecks(process.argv.slice(2), process.env, {
  checks: FIRST_DEPLOYMENT_CHECKS,
  stdout: process.stdout,
  stderr: process.stderr,
});
