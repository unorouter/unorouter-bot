import { db } from "@/lib/db";
import { coinAccount, coinRig } from "@/lib/db-schema";
import {
  addWallet,
  fmt,
  one,
  refused,
  type Account,
  type CoinResult,
  type Tx,
} from "@/core/services/coins/coin.service";
import { eq, sql } from "drizzle-orm";

export type Rig = {
  name: string;
  emoji: string;
  price: number;
  perHour: number;
};

// Every tier pays itself back in roughly ten days of collecting.
export const RIGS: Rig[] = [
  { name: "Old Laptop", emoji: "💻", price: 2_000, perHour: 8 },
  { name: "Gaming PC", emoji: "🖥️", price: 8_000, perHour: 35 },
  { name: "Mining Rig", emoji: "⛏️", price: 30_000, perHour: 130 },
  { name: "Server Rack", emoji: "🗄️", price: 100_000, perHour: 450 },
  { name: "Data Center", emoji: "🏭", price: 350_000, perHour: 1_500 },
];

export const MAX_PER_TIER = 5;
// Earnings stop piling up after this, so the farm needs a visit a few times a day.
export const STORAGE_HOURS = 8;
const HOUR = 3_600_000;

type Owned = typeof coinRig.$inferSelect;

async function rigs(tx: Tx, id: string): Promise<Owned[]> {
  return tx.select().from(coinRig).where(eq(coinRig.memberId, id));
}

function rate(rows: Owned[]): number {
  return rows.reduce((s, r) => s + (RIGS[r.tier]?.perHour ?? 0) * r.count, 0);
}

function pending(acc: Account, perHour: number, now: number): number {
  if (!acc.miningCollectedAt || !perHour) return 0;
  const hours = Math.min(STORAGE_HOURS, (now - acc.miningCollectedAt) / HOUR);
  return Math.floor(hours * perHour);
}

export const MiningService = {
  async farm(id: string): Promise<{
    rows: Owned[];
    perHour: number;
    pending: number;
    fullAt: number | null;
    wallet: number;
  }> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rows = await rigs(tx, id);
      const perHour = rate(rows);
      const now = Date.now();
      return {
        rows,
        perHour,
        pending: pending(acc, perHour, now),
        fullAt: acc.miningCollectedAt
          ? acc.miningCollectedAt + STORAGE_HOURS * HOUR
          : null,
        wallet: acc.wallet,
      };
    });
  },

  async collect(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const amount = pending(acc, rate(await rigs(tx, id)), now);
      if (amount <= 0) {
        return refused(
          "⛏️ Nothing mined yet",
          "Your rigs earn every hour. Buy some with /rigs.",
        );
      }
      await tx
        .update(coinAccount)
        .set({ wallet: acc.wallet + amount, miningCollectedAt: now })
        .where(eq(coinAccount.memberId, id));
      return {
        ok: true,
        tone: "win",
        title: `⛏️ MINED  +${fmt(amount)} 🪙`,
        text: `Your rigs paid out. Storage fills again over the next ${STORAGE_HOURS} hours.`,
        fields: [{ name: "Wallet", value: fmt(acc.wallet + amount) }],
      };
    });
  },

  // Collects first so the new rig never earns backwards in time.
  async buy(id: string, tier: number): Promise<CoinResult> {
    const rig = RIGS[tier];
    if (!rig) return refused("Unknown rig", "Pick one from /rigs.");
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rows = await rigs(tx, id);
      const owned = rows.find((r) => r.tier === tier)?.count ?? 0;
      if (owned >= MAX_PER_TIER) {
        return refused(
          "Rack is full",
          `You can own **${MAX_PER_TIER}** of each rig.`,
        );
      }
      const now = Date.now();
      const earned = pending(acc, rate(rows), now);
      if (acc.wallet + earned < rig.price) {
        return refused(
          "Not enough coins",
          `A ${rig.name} costs **${fmt(rig.price)}** 🪙, you have **${fmt(acc.wallet + earned)}**.`,
        );
      }
      await tx
        .update(coinAccount)
        .set({ miningCollectedAt: now })
        .where(eq(coinAccount.memberId, id));
      await addWallet(tx, id, earned - rig.price);
      await tx
        .insert(coinRig)
        .values({ memberId: id, tier, count: 1 })
        .onConflictDoUpdate({
          target: [coinRig.memberId, coinRig.tier],
          set: { count: sql`${coinRig.count} + 1` },
        });
      return {
        ok: true,
        tone: "jackpot",
        title: `${rig.emoji} BOUGHT A ${rig.name.toUpperCase()}`,
        text: `It mines **${fmt(rig.perHour)}** 🪙 an hour. Collect with /mining.${earned ? `\nCollected **${fmt(earned)}** 🪙 of pending earnings first.` : ""}`,
        fields: [
          { name: "Owned", value: `${owned + 1}/${MAX_PER_TIER}` },
          { name: "Wallet", value: fmt(acc.wallet + earned - rig.price) },
        ],
      };
    });
  },
};
