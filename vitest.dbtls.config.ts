import { defineConfig } from "vitest/config";
import integrationConfig from "./vitest.integration.config";

/**
 * What Prisma verifies of a PostgreSQL server's certificate (PT-11b1, ADR-0226). Kept out of the default run, like
 * the database suite whose settings it takes whole (the engine's two names, the limits, one file at a time), so
 * `pnpm test` needs no server. CI runs it in the `database` job against the two TLS servers that job starts and its
 * own server; `pnpm test:dbtls` runs it locally once `DBTLS_DIR` names the folder of
 * `tests/database/dbtls-certificates.sh` and those servers listen as the job's do. Without either `DBTLS_DIR`
 * or `DATABASE_URL` the run fails: the file fails as it loads, and none of its tests runs.
 */
export default defineConfig({
  resolve: integrationConfig.resolve,
  test: {
    ...integrationConfig.test,
    include: ["tests/database/**/*.dbtls.test.ts"],
  },
});
