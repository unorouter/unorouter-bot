import { db } from "@/lib/db";
import { coinAccount } from "@/lib/db-schema";
import { desc, eq, inArray, sql } from "drizzle-orm";

const HOUR = 3_600_000;
const DAILY_COOLDOWN = 20 * HOUR;
const STREAK_WINDOW = 48 * HOUR;
const STREAK_MAX_BONUS = 10;
const FISH_COOLDOWN = 10 * 60_000;
const ROB_COOLDOWN = HOUR;
const ROB_MIN_WALLET = 100;
const ROB_SUCCESS = 0.4;

type Account = typeof coinAccount.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type CoinTone = "win" | "lose" | "jackpot" | "info";

export type CoinResult = {
  ok: boolean;
  tone: CoinTone;
  title: string;
  text: string;
  fields?: Array<{ name: string; value: string }>;
};

const CATCHES = [
  { name: "👢 an old boot", rarity: "JUNK", min: 0, max: 5, weight: 40 },
  { name: "🐟 a sardine", rarity: "COMMON", min: 10, max: 25, weight: 35 },
  { name: "🐠 a salmon", rarity: "RARE", min: 40, max: 80, weight: 18 },
  { name: "✨ a golden koi", rarity: "EPIC", min: 120, max: 200, weight: 6 },
  {
    name: "🐋 a legendary whale",
    rarity: "LEGENDARY",
    min: 500,
    max: 500,
    weight: 1,
  },
];

export const fmt = (n: number) => n.toLocaleString("en-US");

function roll(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function refused(title: string, text: string): CoinResult {
  return { ok: false, tone: "info", title, text };
}

function readyAt(ms: number): string {
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

function streakBar(streak: number): string {
  const filled = Math.min(streak, STREAK_MAX_BONUS + 1);
  return `${"🔥".repeat(filled)}${"⬛".repeat(STREAK_MAX_BONUS + 1 - filled)}`;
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

export const CoinService = {
  async get(id: string): Promise<Account> {
    return db.transaction((tx) => one(tx, id));
  },

  async daily(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const next = acc.lastDailyAt + DAILY_COOLDOWN;
      if (next > now) {
        return refused(
          "⏳ Daily already claimed",
          `Your next daily is ready ${readyAt(next)}.`,
        );
      }
      const streak =
        now - acc.lastDailyAt <= STREAK_WINDOW ? acc.streak + 1 : 1;
      const bonus = 20 * Math.min(streak - 1, STREAK_MAX_BONUS);
      const reward = 100 + bonus;
      const wallet = acc.wallet + reward;
      await tx
        .update(coinAccount)
        .set({ wallet, streak, lastDailyAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: streak > STREAK_MAX_BONUS ? "jackpot" : "win",
        title: `🎁 DAILY CLAIMED  +${fmt(reward)} 🪙`,
        text: `${streakBar(streak)}\nStreak **${streak}** day${streak === 1 ? "" : "s"}. Come back within 48 hours to keep it going.`,
        fields: [
          { name: "Base", value: "100" },
          { name: "Streak bonus", value: `+${fmt(bonus)}` },
          { name: "Wallet", value: fmt(wallet) },
        ],
      };
    });
  },

  async fish(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const next = acc.lastFishAt + FISH_COOLDOWN;
      if (next > now) {
        return refused(
          "⏳ The fish need a break",
          `Cast again ${readyAt(next)}.`,
        );
      }
      const total = CATCHES.reduce((s, c) => s + c.weight, 0);
      let pick = Math.random() * total;
      const caught = CATCHES.find((c) => (pick -= c.weight) < 0) ?? CATCHES[0]!;
      const value = roll(caught.min, caught.max);
      const wallet = acc.wallet + value;
      await tx
        .update(coinAccount)
        .set({ wallet, lastFishAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone:
          caught.rarity === "LEGENDARY" || caught.rarity === "EPIC"
            ? "jackpot"
            : caught.rarity === "JUNK"
              ? "lose"
              : "win",
        title: `🎣 ${caught.rarity} CATCH  +${fmt(value)} 🪙`,
        text: `You reeled in **${caught.name}**.`,
        fields: [
          { name: "Worth", value: fmt(value) },
          { name: "Wallet", value: fmt(wallet) },
        ],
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
      if (bet > acc.wallet) {
        return refused(
          "Not enough coins",
          `You only have **${fmt(acc.wallet)}** coins in your wallet.`,
        );
      }
      const landed = Math.random() < 0.5 ? "heads" : "tails";
      const won = landed === side;
      const wallet = acc.wallet + (won ? bet : -bet);
      await tx
        .update(coinAccount)
        .set({ wallet })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: won ? (bet >= 1000 ? "jackpot" : "win") : "lose",
        title: won
          ? `${bet >= 1000 ? "🎰 JACKPOT" : "💰 YOU WIN"}  +${fmt(bet)} 🪙`
          : `💸 YOU LOSE  -${fmt(bet)} 🪙`,
        text: `You called **${side}**, the 🪙 landed on **${landed}**.`,
        fields: [
          { name: "Bet", value: fmt(bet) },
          { name: "Payout", value: won ? fmt(bet * 2) : "0" },
          { name: "Wallet", value: fmt(wallet) },
        ],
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
      if (n <= 0 || n > from) {
        return refused(
          "Not enough coins",
          `You have **${fmt(from)}** coins in your ${toBank ? "wallet" : "bank"}.`,
        );
      }
      const wallet = acc.wallet + (toBank ? -n : n);
      const bank = acc.bank + (toBank ? n : -n);
      await tx
        .update(coinAccount)
        .set({ wallet, bank })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: "info",
        title: toBank
          ? `🏦 DEPOSITED ${fmt(n)} 🪙`
          : `👛 WITHDREW ${fmt(n)} 🪙`,
        text: toBank
          ? "Locked in the vault, safe from robbers."
          : "Back in your wallet. Careful, robbers can reach it there.",
        fields: [
          { name: "Wallet", value: fmt(wallet) },
          { name: "Bank", value: fmt(bank) },
        ],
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
      const next = me.lastRobAt + ROB_COOLDOWN;
      if (next > now)
        return refused(
          "⏳ Lie low for a bit",
          `You can rob again ${readyAt(next)}.`,
        );
      if (me.wallet < ROB_MIN_WALLET) {
        return refused(
          "Too broke to rob",
          `You need at least **${ROB_MIN_WALLET}** coins in your wallet to try.`,
        );
      }
      if (them.wallet < ROB_MIN_WALLET) {
        return refused(
          "Not worth it",
          `<@${targetId}> has less than **${ROB_MIN_WALLET}** coins on them.`,
        );
      }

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
          tone: "win",
          title: `🦹 HEIST SUCCESS  +${fmt(stolen)} 🪙`,
          text: `You cleaned out <@${targetId}> and got away clean.`,
          fields: [
            { name: "Stolen", value: fmt(stolen) },
            { name: "Your wallet", value: fmt(me.wallet + stolen) },
          ],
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
        tone: "lose",
        title: `🚨 BUSTED  -${fmt(fine)} 🪙`,
        text: `<@${targetId}> caught you red handed. You paid them **${fmt(fine)}** coins to walk away.`,
        fields: [
          { name: "Fine", value: fmt(fine) },
          { name: "Your wallet", value: fmt(me.wallet - fine) },
        ],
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
