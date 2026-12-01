import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * The race tests' wait, moved here unchanged from `invitations.db.test.ts` (PT-3b1, the CTO's decision 2), so a
 * new race test imports it rather than adding a timer of its own. `contention` binds `contend` to a suite's client
 * and the lock its holder takes unless a test names another.
 */
export async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the contenders never all waited on the lock holder");
}

export type Contend = (
  contenders: (() => Promise<unknown>)[],
  hold?: (tx: Prisma.TransactionClient) => Promise<unknown>,
  beforeRelease?: () => void,
) => Promise<PromiseSettledResult<unknown>[]>;

export function contention(
  prisma: PrismaClient,
  holdOrganization: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Contend {
  /**
   * Start `contenders` while another transaction holds what `hold` locks (the
   * organization's row unless said otherwise), and release them only once every
   * contender is waiting for a lock: the interleaving a race needs, made
   * deterministic. The holder then commits. (The suite's files run one at a
   * time, so no other session waits on a lock meanwhile.)
   */
  async function contend(
    contenders: (() => Promise<unknown>)[],
    hold: (tx: Prisma.TransactionClient) => Promise<unknown> = holdOrganization,
    beforeRelease: () => void = () => undefined,
  ): Promise<PromiseSettledResult<unknown>[]> {
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let signalHeld = (): void => undefined;
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await hold(tx);
        signalHeld();
        await released;
      },
      { timeout: 30_000 },
    );
    await Promise.race([held, holder]);
    const settled = Promise.allSettled(contenders.map((run) => run()));
    try {
      await until(async () => {
        const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
        return (row?.waiting ?? 0) >= contenders.length;
      });
    } finally {
      beforeRelease();
      release();
    }
    await holder;
    return settled;
  }

  return contend;
}
