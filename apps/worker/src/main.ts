import { createLogger } from "@app/observability";
import { loadWorkerEnv } from "@app/shared";
import {
  checkWorkerStart,
  reportWorkerStartRefusal,
  setWorkerExitCode,
  WORKER_EXIT_CODES,
} from "./production/start-check";

// The production worker's start file (ADR-0237). Its one word is `pass`: anything else, or nothing, is refused with
// exit code 2 and a line that echoes none of it. `pass` runs the start check, which refuses every production start
// until a route exists (exit code 4). Only a start it accepts loads the pass and its adapters, which run each step
// once and end (ADR-0245): exit code 0, or 3 when a step throws. Every line is one constant message with closed codes
// and names alone, never an error's text or stack, and the exit code is set, never forced, so the line is not lost on
// a pipe. Developers run the development pipeline (`pnpm --filter @app/worker pipeline`).
const logger = createLogger();
const words = process.argv.slice(2);

if (words.length !== 1 || words[0] !== "pass") {
  logger.error("worker arguments refused");
  setWorkerExitCode(WORKER_EXIT_CODES.argumentsRefused);
} else {
  try {
    const accepted = await checkWorkerStart({
      loadEnv: () => loadWorkerEnv(),
      report: (refusal) => reportWorkerStartRefusal(logger, refusal),
      exit: setWorkerExitCode,
    });
    if (accepted !== null) {
      const { runProductionPass } = await import("./production/pass");
      setWorkerExitCode(await runProductionPass(accepted, logger));
    }
  } catch {
    logger.error("worker start refused");
    setWorkerExitCode(WORKER_EXIT_CODES.notStarted);
  }
}
