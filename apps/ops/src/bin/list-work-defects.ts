import { createWorkDefectListingRepository, getPrismaClient } from "@app/database";
import {
  USAGE,
  listAndReport,
  listStartProblems,
  parseListArguments,
  runListWorkDefects,
} from "../list-work-defects";

// Entry point only: everything it does is in `../list-work-defects.ts`, where it is tested. Exit codes (ADR-0205
// Decision 2): 0 listed, or nothing to list; 2 unusable arguments; 3 not completed; 4 not started.
const parsed = parseListArguments(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  console.error(USAGE);
  process.exit(2);
}

// Before any database client exists (ADR-0205 Decision 4).
const problems = listStartProblems(process.env);
if (problems.length > 0) {
  for (const line of problems) console.error(line);
  process.exit(4);
}

let prisma: ReturnType<typeof getPrismaClient> | undefined;
process.exitCode = await listAndReport(
  () => {
    prisma = getPrismaClient();
    return runListWorkDefects(createWorkDefectListingRepository(prisma), parsed.value);
  },
  async () => {
    await prisma?.$disconnect();
  },
  { out: (line) => console.log(line), err: (line) => console.error(line) },
);
