import { defineConfig } from "@playwright/test";
import production from "./playwright.production.config";

/**
 * The ClamAV outage's two runs in the production-mode job (PT-11b7): the
 * production configuration, its front, browser, limits and report, for
 * `scanner-outage.spec.ts` alone and without its `grepInvert`. Playwright
 * 1.56.1 applies a configuration's `grepInvert` under the command line's
 * `--grep` too, so the default run's exclusion would exclude both tags here
 * as well. Each run names its one tag: `pnpm test:scanner-outage --grep
 * @scanner-down`, then `--grep @scanner-back`.
 */
export default defineConfig({ ...production, testMatch: "scanner-outage.spec.ts", grepInvert: undefined });
