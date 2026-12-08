import { text } from "node:stream/consumers";
import { ARGUMENT_REFUSAL, checkDatabaseAddress } from "../check-database-address";

// Entry point only: everything it does is in `../check-database-address.ts`, where it is tested.
// Exit codes: 0 ok, 1 refused, 2 an argument was given. This script echoes no argument; `pnpm run` does (TODO).
if (process.argv.length > 2) {
  console.error(ARGUMENT_REFUSAL);
  process.exit(2);
}
const verdict = checkDatabaseAddress(await text(process.stdin));
console.log(verdict);
process.exitCode = verdict === "ok" ? 0 : 1;
