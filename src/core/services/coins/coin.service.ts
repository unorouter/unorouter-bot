import { db } from "@/lib/db";
import {
  coinAccount,
  coinAquarium,
  coinHolding,
  coinStake,
  coinStock,
} from "@/lib/db-schema";
import {
  BAIT_PRICE,
  BOUNTY_REWARD,
  FISH_VALUE_MULT,
  QUESTS,
  RARITY_INCOME,
  RARITY_WEIGHT,
  RODS,
  RUSH_MULTIPLIER,
  SPECIES,
  isoWeek,
  weekendRush,
  weeklyBounty,
  type Rarity,
} from "@/core/services/coins/coin.data";
import { desc, eq, inArray, sql } from "drizzle-orm";

const HOUR = 3_600_000;
const DAILY_COOLDOWN = 20 * HOUR;
const STREAK_WINDOW = 48 * HOUR;
const STREAK_MAX_BONUS = 10;
const AQUARIUM_MAX_HOURS = 24;
const HEIST_FINE = 150;
// Caps how fast alts can funnel coins into one main.
const PAY_DAILY_LIMIT = 25_000;
const WEEKLY_COOLDOWN = 7 * 24 * HOUR;
const WEEKLY_REWARD = 5_000;
const DAILY_BASE = 300;
const FISH_SELL: Record<Rarity, number> = {
  COMMON: 8,
  UNCOMMON: 24,
  RARE: 80,
  EPIC: 240,
  LEGENDARY: 1_000,
};

export type Account = typeof coinAccount.$inferSelect;
type AquariumRow = typeof coinAquarium.$inferSelect;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type CoinTone = "win" | "lose" | "jackpot" | "info";

export type CoinResult = {
  ok: boolean;
  tone: CoinTone;
  title: string;
  text: string;
  fields?: Array<{ name: string; value: string }>;
};

export const fmt = (n: number) => n.toLocaleString("en-US");

export function roll(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function refused(title: string, text: string): CoinResult {
  return { ok: false, tone: "info", title, text };
}

export function readyAt(ms: number): string {
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function rushNote(): string {
  return weekendRush() ? `\n⚡ **WEEKEND RUSH** ${RUSH_MULTIPLIER}x coins` : "";
}

function streakBar(streak: number): string {
  const filled = Math.min(streak, STREAK_MAX_BONUS + 1);
  return `${"🔥".repeat(filled)}${"⬛".repeat(STREAK_MAX_BONUS + 1 - filled)}`;
}

export async function lock(
  tx: Tx,
  ids: string[],
): Promise<Map<string, Account>> {
  const unique = [...new Set(ids)].sort();
  await tx
    .insert(coinAccount)
    .values(unique.map((memberId) => ({ memberId })))
    .onConflictDoNothing();
  // Sorted ids give every transaction the same lock order, so multi-player payouts can't deadlock.
  const rows = await tx
    .select()
    .from(coinAccount)
    .where(inArray(coinAccount.memberId, unique))
    .orderBy(coinAccount.memberId)
    .for("update");
  return new Map(rows.map((r) => [r.memberId, r]));
}

export async function one(tx: Tx, id: string): Promise<Account> {
  const row = (await lock(tx, [id])).get(id);
  if (!row) throw new Error(`coin account ${id} missing after upsert`);
  return row;
}

export async function addWallet(
  tx: Tx,
  id: string,
  delta: number,
): Promise<void> {
  await tx
    .update(coinAccount)
    .set({ wallet: sql`${coinAccount.wallet} + ${delta}` })
    .where(eq(coinAccount.memberId, id));
}

// Today's quest, rolled on first touch of the UTC day.
async function ensureQuest(tx: Tx, acc: Account): Promise<Account> {
  if (acc.questDay === today()) return acc;
  const kind = QUESTS[Math.floor(Math.random() * QUESTS.length)]!;
  const target = roll(kind.min, kind.max);
  const next = {
    questDay: today(),
    questKind: kind.id,
    questProgress: 0,
    questTarget: target,
    questReward: target * kind.rewardPer,
    questDone: false,
  };
  await tx
    .update(coinAccount)
    .set(next)
    .where(eq(coinAccount.memberId, acc.memberId));
  return { ...acc, ...next };
}

// Advances today's quest and pays it on completion. Returns a line for the result embed.
export async function advanceQuest(
  tx: Tx,
  id: string,
  kind: string,
): Promise<string | null> {
  const acc = await ensureQuest(tx, await one(tx, id));
  if (acc.questKind !== kind || acc.questDone) return null;
  const progress = Math.min(acc.questTarget, acc.questProgress + 1);
  const done = progress >= acc.questTarget;
  await tx
    .update(coinAccount)
    .set({ questProgress: progress, questDone: done })
    .where(eq(coinAccount.memberId, id));
  if (!done) return `📜 Quest ${progress}/${acc.questTarget}`;
  await addWallet(tx, id, acc.questReward);
  return `📜 **QUEST COMPLETE** +${fmt(acc.questReward)} 🪙`;
}

function questLabel(acc: Account): string {
  const kind = QUESTS.find((q) => q.id === acc.questKind);
  if (!kind) return "No quest yet, play anything to get one.";
  const state = acc.questDone
    ? "✅ done"
    : `${acc.questProgress}/${acc.questTarget}`;
  return `${kind.label(acc.questTarget)} (${state}) for **${fmt(acc.questReward)}** 🪙`;
}

const RARITY_RANK: Record<Rarity, number> = {
  COMMON: 0,
  UNCOMMON: 1,
  RARE: 2,
  EPIC: 3,
  LEGENDARY: 4,
};

function pickRarity(): Rarity {
  const total = SPECIES_RARITIES.reduce((s, r) => s + RARITY_WEIGHT[r], 0);
  let pick = Math.random() * total;
  for (const r of SPECIES_RARITIES)
    if ((pick -= RARITY_WEIGHT[r]) < 0) return r;
  return "COMMON";
}

const SPECIES_RARITIES: Rarity[] = [
  "COMMON",
  "UNCOMMON",
  "RARE",
  "EPIC",
  "LEGENDARY",
];

const NON_LEGENDARY = SPECIES.filter((s) => s.rarity !== "LEGENDARY");

async function aquariumRows(tx: Tx, id: string): Promise<AquariumRow[]> {
  return tx.select().from(coinAquarium).where(eq(coinAquarium.memberId, id));
}

function hourlyIncome(species: string[]): number {
  return species.reduce((sum, sid) => {
    const s = SPECIES.find((x) => x.id === sid);
    return sum + (s ? RARITY_INCOME[s.rarity] : 0);
  }, 0);
}

function pendingIncome(acc: Account, perHour: number, now: number): number {
  if (!acc.aquariumCollectedAt) return 0;
  const hours = Math.min(
    AQUARIUM_MAX_HOURS,
    (now - acc.aquariumCollectedAt) / HOUR,
  );
  return Math.floor(hours * perHour);
}

export const CoinService = {
  async get(id: string): Promise<Account> {
    return db.transaction(async (tx) => ensureQuest(tx, await one(tx, id)));
  },

  // Takes a stake up front and records it. Null when the wallet can't cover it.
  async debit(id: string, amount: number): Promise<number | null> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      if (amount <= 0 || acc.wallet < amount) return null;
      await addWallet(tx, id, -amount);
      const [row] = await tx
        .insert(coinStake)
        .values({ memberId: id, amount })
        .returning({ id: coinStake.id });
      return row?.id ?? null;
    });
  },

  // Adds to a running stake (blackjack double). False when the wallet can't cover it.
  async raise(stakeId: number, id: string, extra: number): Promise<boolean> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      if (extra <= 0 || acc.wallet < extra) return false;
      const updated = await tx
        .update(coinStake)
        .set({ amount: sql`${coinStake.amount} + ${extra}` })
        .where(eq(coinStake.id, stakeId))
        .returning({ id: coinStake.id });
      if (!updated.length) return false;
      await addWallet(tx, id, -extra);
      return true;
    });
  },

  // Closes a stake and pays the result. A stake already refunded at boot pays nothing.
  async settle(
    stakeId: number,
    id: string,
    payout: number,
    quest?: string,
  ): Promise<string | null> {
    return db.transaction(async (tx) => {
      const closed = await tx
        .delete(coinStake)
        .where(eq(coinStake.id, stakeId))
        .returning({ id: coinStake.id });
      if (!closed.length) return null;
      await one(tx, id);
      if (payout > 0) await addWallet(tx, id, payout);
      return quest ? advanceQuest(tx, id, quest) : null;
    });
  },

  // Boot only: every open stake belongs to a game the restart killed.
  async refundOpenStakes(): Promise<number> {
    return db.transaction(async (tx) => {
      const open = await tx.delete(coinStake).returning();
      for (const s of open) {
        await one(tx, s.memberId);
        await addWallet(tx, s.memberId, s.amount);
      }
      return open.length;
    });
  },

  async credit(
    id: string,
    amount: number,
    quest?: string,
  ): Promise<string | null> {
    return db.transaction(async (tx) => {
      await one(tx, id);
      if (amount > 0) await addWallet(tx, id, amount);
      return quest ? advanceQuest(tx, id, quest) : null;
    });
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
      // A missed day halves the streak instead of wiping it.
      const kept = now - acc.lastDailyAt <= STREAK_WINDOW;
      const streak = kept ? acc.streak + 1 : Math.floor(acc.streak / 2) + 1;
      const bonus = 50 * Math.min(streak - 1, STREAK_MAX_BONUS);
      const reward =
        (DAILY_BASE + bonus) * (weekendRush() ? RUSH_MULTIPLIER : 1);
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet + reward, streak, lastDailyAt: now })
        .where(eq(coinAccount.memberId, id));
      const lost =
        !kept && acc.streak > 1
          ? `\nYou missed a day, so your streak dropped from ${acc.streak} to ${streak}.`
          : "";
      return {
        ok: true,
        tone: streak > STREAK_MAX_BONUS ? "jackpot" : "win",
        title: `🎁 DAILY CLAIMED  +${fmt(reward)} 🪙`,
        text: `${streakBar(streak)}\nStreak **${streak}** day${streak === 1 ? "" : "s"}. Come back within 48 hours to keep it going.${lost}${rushNote()}`,
        fields: [
          { name: "Base", value: fmt(DAILY_BASE) },
          { name: "Streak bonus", value: `+${fmt(bonus)}` },
          { name: "Wallet", value: fmt(acc.wallet + reward) },
        ],
      };
    });
  },

  async fish(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rod = RODS[acc.rod] ?? RODS[0]!;
      const now = Date.now();
      const next = acc.lastFishAt + rod.cooldownMin * 60_000;
      if (next > now) {
        return refused(
          "⏳ The fish need a break",
          `Cast again ${readyAt(next)}. A better rod in /shop casts faster.`,
        );
      }

      const owned = new Set((await aquariumRows(tx, id)).map((r) => r.species));
      const legendsOpen = NON_LEGENDARY.every((s) => owned.has(s.id));

      let rarity = pickRarity();
      const usedBait = acc.bait > 0;
      const rerolls = (usedBait ? 1 : 0) + (Math.random() < rod.luck ? 1 : 0);
      for (let i = 0; i < rerolls; i++) {
        const second = pickRarity();
        if (RARITY_RANK[second] > RARITY_RANK[rarity]) rarity = second;
      }
      const lines: string[] = [];
      if (rarity === "LEGENDARY" && !legendsOpen) {
        rarity = "EPIC";
        lines.push(
          "🌊 Something *enormous* tugged and slipped away. Legends only bite for anglers with a complete aquarium.",
        );
      }
      const pool = SPECIES.filter((s) => s.rarity === rarity);
      const species = pool[Math.floor(Math.random() * pool.length)]!;
      const kg =
        Math.round(
          (species.minKg +
            (species.maxKg - species.minKg) * Math.random() ** 2) *
            100,
        ) / 100;

      await tx
        .update(coinAccount)
        .set({ lastFishAt: now, bait: usedBait ? acc.bait - 1 : acc.bait })
        .where(eq(coinAccount.memberId, id));

      if (kg > rod.maxKg) {
        return {
          ok: true,
          tone: "lose",
          title: "💥 LINE SNAPPED",
          text: `You hooked a **${kg} kg ${species.emoji} ${species.name}** (${species.rarity}) but your ${rod.name} only holds ${rod.maxKg} kg.\nUpgrade in /shop to land it next time.`,
        };
      }

      const value =
        Math.max(
          1,
          Math.round(kg * species.coinsPerKg * FISH_VALUE_MULT * rod.valueMult),
        ) * (weekendRush() ? RUSH_MULTIPLIER : 1);
      await addWallet(tx, id, value);

      const grams = Math.round(kg * 1000);
      await tx
        .insert(coinAquarium)
        .values({ memberId: id, species: species.id, bestGrams: grams })
        .onConflictDoUpdate({
          target: [coinAquarium.memberId, coinAquarium.species],
          set: {
            bestGrams: sql`greatest(${coinAquarium.bestGrams}, ${grams})`,
            caught: sql`${coinAquarium.caught} + 1`,
          },
        });
      if (!owned.has(species.id)) {
        if (owned.size === 0) {
          await tx
            .update(coinAccount)
            .set({ aquariumCollectedAt: now })
            .where(eq(coinAccount.memberId, id));
        }
        lines.push(
          `🆕 **NEW SPECIES** added to your /aquarium (${owned.size + 1}/${SPECIES.length})`,
        );
      }

      const week = isoWeek();
      const bounty = weeklyBounty(week);
      if (
        species.id === bounty.species.id &&
        kg >= bounty.minKg &&
        acc.bountyWeek !== week
      ) {
        await addWallet(tx, id, BOUNTY_REWARD);
        await tx
          .update(coinAccount)
          .set({ bountyWeek: week })
          .where(eq(coinAccount.memberId, id));
        lines.push(`🎯 **WEEKLY BOUNTY CLAIMED** +${fmt(BOUNTY_REWARD)} 🪙`);
      }
      if (usedBait) lines.push(`🪱 Used 1 bait (${acc.bait - 1} left)`);
      const quest = await advanceQuest(tx, id, "fish");
      if (quest) lines.push(quest);

      const big = rarity === "EPIC" || rarity === "LEGENDARY";
      return {
        ok: true,
        tone: big ? "jackpot" : "win",
        title: `🎣 ${rarity} CATCH  +${fmt(value)} 🪙`,
        text: `You reeled in a **${kg} kg ${species.emoji} ${species.name}**.${lines.length ? `\n\n${lines.join("\n")}` : ""}${rushNote()}`,
        fields: [
          { name: "Rod", value: rod.name },
          { name: "Worth", value: fmt(value) },
          { name: "Wallet", value: fmt(acc.wallet + value) },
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
      await addWallet(tx, id, won ? bet : -bet);
      const quest = won ? await advanceQuest(tx, id, "flipwin") : null;
      return {
        ok: true,
        tone: won ? (bet >= 10_000 ? "jackpot" : "win") : "lose",
        title: won
          ? `${bet >= 10_000 ? "💰 BIG WIN" : "💰 YOU WIN"}  +${fmt(bet)} 🪙`
          : `💸 YOU LOSE  -${fmt(bet)} 🪙`,
        text: `You called **${side}**, the 🪙 landed on **${landed}**.${quest ? `\n${quest}` : ""}`,
        fields: [
          { name: "Bet", value: fmt(bet) },
          { name: "Payout", value: won ? fmt(bet * 2) : "0" },
          { name: "Wallet", value: fmt(acc.wallet + (won ? bet : -bet)) },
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
          ? "Locked in the vault, safe from heists."
          : "Back in your wallet. Careful, heists can reach it there.",
        fields: [
          { name: "Wallet", value: fmt(wallet) },
          { name: "Bank", value: fmt(bank) },
        ],
      };
    });
  },

  // Sends the same amount to each recipient. The daily limit counts the total.
  async pay(from: string, to: string[], amount: number): Promise<CoinResult> {
    const total = amount * to.length;
    return db.transaction(async (tx) => {
      const rows = await lock(tx, [from, ...to]);
      const me = rows.get(from);
      if (!me) throw new Error("coin account missing after upsert");
      const sentToday = me.payDay === today() ? me.paidToday : 0;
      const left = PAY_DAILY_LIMIT - sentToday;
      if (total > left) {
        return refused(
          "📤 Daily send limit",
          `You can send **${fmt(PAY_DAILY_LIMIT)}** 🪙 a day and have **${fmt(Math.max(0, left))}** left today.`,
        );
      }
      if (total > me.wallet) {
        return refused(
          "Not enough coins",
          `That's **${fmt(total)}** 🪙 in total, you only have **${fmt(me.wallet)}** in your wallet.`,
        );
      }
      await tx
        .update(coinAccount)
        .set({
          wallet: me.wallet - total,
          payDay: today(),
          paidToday: sentToday + total,
        })
        .where(eq(coinAccount.memberId, from));
      for (const id of to) await addWallet(tx, id, amount);
      const names = to.map((id) => `<@${id}>`).join(", ");
      return {
        ok: true,
        tone: "win",
        title: `💸 SENT ${fmt(total)} 🪙`,
        text: `<@${from}> sent **${fmt(amount)}** 🪙 to ${names}.`,
        fields: [
          { name: "Your wallet", value: fmt(me.wallet - total) },
          {
            name: "Sent today",
            value: `${fmt(sentToday + total)}/${fmt(PAY_DAILY_LIMIT)}`,
          },
        ],
      };
    });
  },

  async weekly(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const next = acc.lastWeeklyAt + WEEKLY_COOLDOWN;
      if (next > now) {
        return refused(
          "⏳ Weekly already claimed",
          `Your next weekly is ready ${readyAt(next)}.`,
        );
      }
      const reward = WEEKLY_REWARD * (weekendRush() ? RUSH_MULTIPLIER : 1);
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet + reward, lastWeeklyAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: "jackpot",
        title: `📅 WEEKLY CLAIMED  +${fmt(reward)} 🪙`,
        text: `See you in 7 days.${rushNote()}`,
        fields: [{ name: "Wallet", value: fmt(acc.wallet + reward) }],
      };
    });
  },

  // Sells repeat catches. One of each species stays, so income and legends are unaffected.
  async sellFish(id: string, rarity: Rarity | null): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      await one(tx, id);
      const rows = await aquariumRows(tx, id);
      let total = 0;
      let sold = 0;
      for (const r of rows) {
        const sp = SPECIES.find((x) => x.id === r.species);
        if (!sp || r.caught < 2) continue;
        if (rarity ? sp.rarity !== rarity : sp.rarity === "LEGENDARY") continue;
        const extra = r.caught - 1;
        total += extra * FISH_SELL[sp.rarity];
        sold += extra;
        await tx
          .update(coinAquarium)
          .set({ caught: 1 })
          .where(eq(coinAquarium.id, r.id));
      }
      if (!sold) {
        return refused(
          "🐟 Nothing to sell",
          "Only repeat catches sell, one of each species stays in your aquarium.",
        );
      }
      await addWallet(tx, id, total);
      return {
        ok: true,
        tone: "win",
        title: `🐟 SOLD ${sold} FISH  +${fmt(total)} 🪙`,
        text: "One of every species stays in your aquarium, so its income is unchanged.",
      };
    });
  },

  async buyRod(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const next = RODS[acc.rod + 1];
      if (!next) {
        return refused(
          "🔱 Maxed out",
          "You already wield the best rod in the sea.",
        );
      }
      if (acc.wallet < next.price) {
        return refused(
          "Not enough coins",
          `The ${next.name} costs **${fmt(next.price)}**, you have **${fmt(acc.wallet)}** in your wallet.`,
        );
      }
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet - next.price, rod: acc.rod + 1 })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: "jackpot",
        title: `🎣 NEW ROD  ${next.name}`,
        text: `Holds up to **${fmt(next.maxKg)} kg** and casts every **${next.cooldownMin} min**.`,
        fields: [{ name: "Wallet", value: fmt(acc.wallet - next.price) }],
      };
    });
  },

  async buyBait(id: string, count: number): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const cost = count * BAIT_PRICE;
      if (acc.wallet < cost) {
        return refused(
          "Not enough coins",
          `${count} bait costs **${fmt(cost)}**, you have **${fmt(acc.wallet)}** in your wallet.`,
        );
      }
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet - cost, bait: acc.bait + count })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: "info",
        title: `🪱 BOUGHT ${count} BAIT`,
        text: "Each cast uses one and rolls the catch twice, keeping the rarer fish.",
        fields: [
          { name: "Bait", value: fmt(acc.bait + count) },
          { name: "Wallet", value: fmt(acc.wallet - cost) },
        ],
      };
    });
  },

  async aquarium(id: string): Promise<{
    acc: Account;
    rows: AquariumRow[];
    perHour: number;
    pending: number;
  }> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rows = await aquariumRows(tx, id);
      const perHour = hourlyIncome(rows.map((r) => r.species));
      return {
        acc,
        rows,
        perHour,
        pending: pendingIncome(acc, perHour, Date.now()),
      };
    });
  },

  async collect(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rows = await aquariumRows(tx, id);
      const now = Date.now();
      const pending = pendingIncome(
        acc,
        hourlyIncome(rows.map((r) => r.species)),
        now,
      );
      if (pending <= 0) {
        return refused(
          "🐠 Nothing to collect",
          "Your aquarium earns coins every hour. Catch more species to earn faster.",
        );
      }
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet + pending, aquariumCollectedAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: "win",
        title: `🐠 AQUARIUM PAYOUT  +${fmt(pending)} 🪙`,
        text: "Visitors paid to see your fish. It fills up again over the next 24 hours.",
        fields: [{ name: "Wallet", value: fmt(acc.wallet + pending) }],
      };
    });
  },

  questLabel,

  // Pays the crew of a successful heist, or fines a failed one, in one transaction.
  async settleHeist(
    crew: string[],
    targetId: string,
    success: boolean,
  ): Promise<{ total: number; each: number }> {
    return db.transaction(async (tx) => {
      const rows = await lock(tx, [...crew, targetId]);
      const target = rows.get(targetId);
      if (!target) throw new Error("heist target missing");
      if (success) {
        const each = Math.floor(
          (target.wallet * roll(20, 40)) / 100 / crew.length,
        );
        await addWallet(tx, targetId, -each * crew.length);
        for (const id of crew) {
          await addWallet(tx, id, each);
          if (crew.length > 1) await advanceQuest(tx, id, "heist");
        }
        return { total: each * crew.length, each };
      }
      let paid = 0;
      for (const id of crew) {
        const fine = Math.min(rows.get(id)?.wallet ?? 0, HEIST_FINE);
        await addWallet(tx, id, -fine);
        if (crew.length > 1) await advanceQuest(tx, id, "heist");
        paid += fine;
      }
      await addWallet(tx, targetId, paid);
      return { total: paid, each: HEIST_FINE };
    });
  },

  async wallet(id: string): Promise<number> {
    return db.transaction(async (tx) => (await one(tx, id)).wallet);
  },

  async top(
    limit: number,
  ): Promise<Array<{ memberId: string; total: number }>> {
    // Shares count at today's price, so investors rank by what they could cash out.
    const stocks = sql<number>`coalesce((select sum(${coinHolding.shares} * ${coinStock.price}) from ${coinHolding} join ${coinStock} on ${coinStock.symbol} = ${coinHolding.symbol} where ${coinHolding.memberId} = ${coinAccount.memberId}), 0)`;
    const total = sql<number>`floor(${coinAccount.wallet} + ${coinAccount.bank} + ${stocks})::float8`;
    return db
      .select({ memberId: coinAccount.memberId, total })
      .from(coinAccount)
      .orderBy(desc(total))
      .limit(limit);
  },
};
