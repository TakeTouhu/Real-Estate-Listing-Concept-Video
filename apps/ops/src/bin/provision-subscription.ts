import { createSubscriptionRepository, getPrismaClient } from "@app/database";
import {
  USAGE,
  parseProvisionArguments,
  provisionAndReport,
  runProvisionSubscription,
  startProblems,
} from "../provision-subscription";

// Entry point only: everything it does is in `../provision-subscription.ts`, where it is tested.
// Exit codes (ADR-0205 Decision 2): 0 done, 1 refused, 2 unusable arguments, 3 not completed, 4 not started.
const parsed = parseProvisionArguments(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  console.error(USAGE);
  process.exit(2);
}

// Before any database client exists (ADR-0205 Decision 4).
const problems = startProblems(process.env);
if (problems.length > 0) {
  for (const line of problems) console.error(line);
  process.exit(4);
}

let prisma: ReturnType<typeof getPrismaClient> | undefined;
process.exitCode = await provisionAndReport(
  () => {
    prisma = getPrismaClient();
    return runProvisionSubscription(createSubscriptionRepository(prisma), parsed.value);
  },
  async () => {
    await prisma?.$disconnect();
  },
  { out: (line) => console.log(line), err: (line) => console.error(line) },
);
