import { db } from "@/lib/db";
import { coinAccount } from "@/lib/db-schema";
import { desc, eq, inArray, sql } from "drizzle-orm";

const HOUR = 3_600_000;
const DAILY_COOLDOWN = 20 * HOUR;
const STREAK_WINDOW = 48 * HOUR;
const FISH_COOLDOWN = 10 * 60_000;
const ROB_COOLDOWN = HOUR;
const ROB_MIN_WALLET = 100;
const ROB_SUCCESS = 0.4;

type Account = typeof coinAccount.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const CATCHES = [
  { name: "an old boot", min: 0, max: 5, weight: 40 },
  { name: "a sardine", min: 10, max: 25, weight: 35 },
  { name: "a salmon", min: 40, max: 80, weight: 18 },
  { name: "a golden koi", min: 120, max: 200, weight: 6 },
  { name: "a legendary whale", min: 500, max: 500, weight: 1 },
];

function roll(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

async function lock(tx: Tx, ids: string[]): Promise<Map<string, Account>> {
  await tx
    .insert(coinAccount)
    .values(ids.map((memberId) => ({ memberId })))
    .onConflictDoNothing();
  // Sorted ids give every transaction the same lock order, so two robs can't deadlock.
  const rows = await tx
    .select()
    .from(coinAccount)
    .where(inArray(coinAccount.memberId, [...ids].sort()))
    .orderBy(coinAccount.memberId)
    .for("update");
  return new Map(rows.map((r) => [r.memberId, r]));
}

async function one(tx: Tx, id: string): Promise<Account> {
  const row = (await lock(tx, [id])).get(id);
  if (!row) throw new Error(`coin account ${id} missing after upsert`);
  return row;
}

export type CoinResult =
  { ok: true; text: string } | { ok: false; text: string };

export const CoinService = {
  async get(id: string): Promise<Account> {
    return db.transaction((tx) => one(tx, id));
  },

  async daily(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const wait = acc.lastDailyAt + DAILY_COOLDOWN - now;
      if (wait > 0)
        return {
          ok: false,
          text: `Your next daily is ready <t:${Math.floor((now + wait) / 1000)}:R>.`,
        };
      const streak =
        now - acc.lastDailyAt <= STREAK_WINDOW ? acc.streak + 1 : 1;
      const reward = 100 + 20 * Math.min(streak - 1, 10);
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet + reward, streak, lastDailyAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        text: `You claimed **${reward}** coins. Streak ${streak} day${streak === 1 ? "" : "s"}, come back within 48 hours to keep it.`,
      };
    });
  },

  async fish(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const wait = acc.lastFishAt + FISH_COOLDOWN - now;
      if (wait > 0)
        return {
          ok: false,
          text: `The fish need a break. Cast again <t:${Math.floor((now + wait) / 1000)}:R>.`,
        };
      const total = CATCHES.reduce((s, c) => s + c.weight, 0);
      let pick = Math.random() * total;
      const caught = CATCHES.find((c) => (pick -= c.weight) < 0) ?? CATCHES[0]!;
      const value = roll(caught.min, caught.max);
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet + value, lastFishAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        text: `You caught ${caught.name} worth **${value}** coins.`,
      };
    });
  },

  async coinflip(
    id: string,
    bet: number,
    side: "heads" | "tails",
  ): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      if (bet > acc.wallet)
        return {
          ok: false,
          text: `You only have **${acc.wallet}** coins in your wallet.`,
        };
      const landed = Math.random() < 0.5 ? "heads" : "tails";
      const won = landed === side;
      const wallet = acc.wallet + (won ? bet : -bet);
      await tx
        .update(coinAccount)
        .set({ wallet })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        text: `It landed on **${landed}**. ${won ? `You won **${bet}**` : `You lost **${bet}**`} coins, wallet now **${wallet}**.`,
      };
    });
  },

  async move(
    id: string,
    amount: number | "all",
    toBank: boolean,
  ): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const from = toBank ? acc.wallet : acc.bank;
      const n = amount === "all" ? from : amount;
      if (n <= 0 || n > from)
        return {
          ok: false,
          text: `You have **${from}** coins in your ${toBank ? "wallet" : "bank"}.`,
        };
      const wallet = acc.wallet + (toBank ? -n : n);
      const bank = acc.bank + (toBank ? n : -n);
      await tx
        .update(coinAccount)
        .set({ wallet, bank })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        text: `Moved **${n}** coins. Wallet **${wallet}**, bank **${bank}**.`,
      };
    });
  },

  async rob(id: string, targetId: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const rows = await lock(tx, [id, targetId]);
      const me = rows.get(id);
      const them = rows.get(targetId);
      if (!me || !them) throw new Error("coin accounts missing after upsert");
      const now = Date.now();
      const wait = me.lastRobAt + ROB_COOLDOWN - now;
      if (wait > 0)
        return {
          ok: false,
          text: `Lie low for a bit. You can rob again <t:${Math.floor((now + wait) / 1000)}:R>.`,
        };
      if (me.wallet < ROB_MIN_WALLET)
        return {
          ok: false,
          text: `You need at least **${ROB_MIN_WALLET}** coins in your wallet to rob someone.`,
        };
      if (them.wallet < ROB_MIN_WALLET)
        return {
          ok: false,
          text: `<@${targetId}> has less than **${ROB_MIN_WALLET}** coins on them, not worth it.`,
        };

      if (Math.random() < ROB_SUCCESS) {
        const stolen = Math.floor((them.wallet * roll(10, 30)) / 100);
        await tx
          .update(coinAccount)
          .set({ wallet: me.wallet + stolen, lastRobAt: now })
          .where(eq(coinAccount.memberId, id));
        await tx
          .update(coinAccount)
          .set({ wallet: them.wallet - stolen })
          .where(eq(coinAccount.memberId, targetId));
        return {
          ok: true,
          text: `You robbed <@${targetId}> and got away with **${stolen}** coins.`,
        };
      }
      const fine = Math.min(
        me.wallet,
        Math.max(50, Math.floor(me.wallet / 10)),
      );
      await tx
        .update(coinAccount)
        .set({ wallet: me.wallet - fine, lastRobAt: now })
        .where(eq(coinAccount.memberId, id));
      await tx
        .update(coinAccount)
        .set({ wallet: them.wallet + fine })
        .where(eq(coinAccount.memberId, targetId));
      return {
        ok: true,
        text: `You got caught robbing <@${targetId}> and paid them **${fine}** coins.`,
      };
    });
  },

  async top(
    limit: number,
  ): Promise<Array<{ memberId: string; total: number }>> {
    const total = sql<number>`(${coinAccount.wallet} + ${coinAccount.bank})::float8`;
    return db
      .select({ memberId: coinAccount.memberId, total })
      .from(coinAccount)
      .orderBy(desc(total))
      .limit(limit);
  },
};
