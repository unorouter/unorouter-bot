import { db } from "@/lib/db";
import { coinAccount, coinCreature } from "@/lib/db-schema";
import {
  CREATURES,
  CREATURE_SELL,
  CREATURE_WEIGHT,
  RARITIES,
  creatureStats,
  type Creature,
  type Rarity,
} from "@/core/services/coins/coin.data";
import {
  addWallet,
  advanceQuest,
  fmt,
  lock,
  one,
  readyAt,
  refused,
  roll,
  today,
  type CoinResult,
  type Tx,
} from "@/core/services/coins/coin.service";
import { and, eq, gt, sql } from "drizzle-orm";

const HUNT_COOLDOWN_MS = 90_000;
const BATTLE_COOLDOWN_MS = 2 * 60_000;
const CRATE_CHANCE = 0.08;
const TEAM_SIZE = 3;
const MAX_ROUNDS = 20;
const GIFTS_PER_DAY = 5;

type Owned = typeof coinCreature.$inferSelect;
export type Fighter = {
  creature: Creature;
  hp: number;
  maxHp: number;
  atk: number;
  level: number;
};

const RANK: Record<Rarity, number> = {
  COMMON: 0,
  UNCOMMON: 1,
  RARE: 2,
  EPIC: 3,
  LEGENDARY: 4,
};

function pickRarity(floor: Rarity = "COMMON"): Rarity {
  const pool = RARITIES.filter((r) => RANK[r] >= RANK[floor]);
  const total = pool.reduce((s, r) => s + CREATURE_WEIGHT[r], 0);
  let pick = Math.random() * total;
  for (const r of pool) if ((pick -= CREATURE_WEIGHT[r]) < 0) return r;
  return floor;
}

function randomCreature(rarity: Rarity): Creature {
  const pool = CREATURES.filter((c) => c.rarity === rarity);
  return pool[Math.floor(Math.random() * pool.length)]!;
}

function byId(id: string): Creature | undefined {
  return CREATURES.find((c) => c.id === id);
}

function label(c: Creature): string {
  return `${c.emoji} ${c.name}`;
}

async function addCreature(
  tx: Tx,
  memberId: string,
  creature: string,
): Promise<boolean> {
  const [existing] = await tx
    .select({ id: coinCreature.id })
    .from(coinCreature)
    .where(
      and(
        eq(coinCreature.memberId, memberId),
        eq(coinCreature.creature, creature),
      ),
    );
  await tx
    .insert(coinCreature)
    .values({ memberId, creature })
    .onConflictDoUpdate({
      target: [coinCreature.memberId, coinCreature.creature],
      set: { count: sql`${coinCreature.count} + 1` },
    });
  return !existing;
}

async function owned(tx: Tx, memberId: string): Promise<Owned[]> {
  return tx
    .select()
    .from(coinCreature)
    .where(eq(coinCreature.memberId, memberId));
}

function fighter(row: Owned): Fighter | null {
  const c = byId(row.creature);
  if (!c) return null;
  const s = creatureStats(c, row.xp);
  return { creature: c, hp: s.hp, maxHp: s.hp, atk: s.atk, level: s.level };
}

function power(row: Owned): number {
  const f = fighter(row);
  return f ? f.hp + f.atk * 4 : 0;
}

function teamRows(acc: { team: string }, rows: Owned[]): Owned[] {
  const ids = acc.team.split(",").filter(Boolean);
  const picked = ids
    .map((id) => rows.find((r) => r.creature === id))
    .filter((r): r is Owned => Boolean(r));
  return picked.length
    ? picked
    : [...rows].sort((a, b) => power(b) - power(a)).slice(0, TEAM_SIZE);
}

// Each wild fighter is matched to 80 to 105% of the player's average fighter
// power, so a lucky legendary on the other side no longer decides the fight.
function wildTeam(mine: Fighter[]): Fighter[] {
  const target = mine.reduce((s, f) => s + f.hp + f.atk * 4, 0) / mine.length;
  return mine.map(() => {
    const options: Fighter[] = [];
    for (const c of CREATURES) {
      for (let level = 1; level <= 40; level++) {
        const s = creatureStats(c, (level - 1) ** 2 * 20);
        const p = s.hp + s.atk * 4;
        if (p >= target * 0.8 && p <= target * 1.05) {
          options.push({
            creature: c,
            hp: s.hp,
            maxHp: s.hp,
            atk: s.atk,
            level: s.level,
          });
        }
      }
    }
    if (options.length)
      return options[Math.floor(Math.random() * options.length)]!;
    const c = randomCreature("COMMON");
    const s = creatureStats(c, 0);
    return { creature: c, hp: s.hp, maxHp: s.hp, atk: s.atk, level: s.level };
  });
}

// Every living fighter hits a random living enemy each round until a side falls.
export function simulate(
  a: Fighter[],
  b: Fighter[],
): { aWins: boolean; log: string[] } {
  const log: string[] = [];
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    for (const [atk, def] of [
      [a, b],
      [b, a],
    ] as const) {
      for (const f of atk.filter((x) => x.hp > 0)) {
        const alive = def.filter((x) => x.hp > 0);
        if (!alive.length) break;
        const target = alive[Math.floor(Math.random() * alive.length)]!;
        const crit = Math.random() < 0.1;
        const dmg = Math.max(
          1,
          Math.round(f.atk * (0.8 + Math.random() * 0.4) * (crit ? 2 : 1)),
        );
        target.hp = Math.max(0, target.hp - dmg);
        if (target.hp === 0 || crit) {
          log.push(
            `R${round} ${label(f.creature)} ${crit ? "**CRITS**" : "hits"} ${label(target.creature)} for ${dmg}${target.hp === 0 ? " 💀" : ""}`,
          );
        }
      }
      if (!b.some((x) => x.hp > 0)) return { aWins: true, log };
      if (!a.some((x) => x.hp > 0)) return { aWins: false, log };
    }
  }
  const left = (t: Fighter[]) => t.reduce((s, f) => s + f.hp / f.maxHp, 0);
  return { aWins: left(a) >= left(b), log };
}

function teamLine(team: Fighter[]): string {
  return team
    .map(
      (f) =>
        `${f.creature.emoji} Lv${f.level} ${f.hp > 0 ? `❤️${f.hp}` : "💀"}`,
    )
    .join("  ");
}

async function grantXp(
  tx: Tx,
  memberId: string,
  ids: string[],
  xp: number,
): Promise<void> {
  for (const creature of ids) {
    await tx
      .update(coinCreature)
      .set({ xp: sql`${coinCreature.xp} + ${xp}` })
      .where(
        and(
          eq(coinCreature.memberId, memberId),
          eq(coinCreature.creature, creature),
        ),
      );
  }
}

export const CreatureService = {
  async hunt(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const next = acc.lastHuntAt + HUNT_COOLDOWN_MS;
      if (next > now)
        return refused(
          "⏳ Still tracking",
          `You can hunt again ${readyAt(next)}.`,
        );
      await tx
        .update(coinAccount)
        .set({ lastHuntAt: now })
        .where(eq(coinAccount.memberId, id));

      const caught: string[] = [];
      let best: Rarity = "COMMON";
      for (let i = roll(1, 3); i > 0; i--) {
        const rarity = pickRarity();
        if (RANK[rarity] > RANK[best]) best = rarity;
        const c = randomCreature(rarity);
        const isNew = await addCreature(tx, id, c.id);
        caught.push(
          `${label(c)} *(${rarity.toLowerCase()})*${isNew ? " 🆕" : ""}`,
        );
      }
      const lines = [caught.join("\n")];
      if (Math.random() < CRATE_CHANCE) {
        await tx
          .update(coinAccount)
          .set({ crates: acc.crates + 1 })
          .where(eq(coinAccount.memberId, id));
        lines.push("\n📦 **You found a crate!** Open it with /crate.");
      }
      const quest = await advanceQuest(tx, id, "hunt");
      if (quest) lines.push(quest);
      return {
        ok: true,
        tone: RANK[best] >= 3 ? "jackpot" : "win",
        title: `🏹 HUNT  ${caught.length} caught`,
        text: lines.join("\n"),
      };
    });
  },

  async openCrate(id: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      if (acc.crates <= 0)
        return refused(
          "📦 No crates",
          "Crates drop sometimes while you /hunt.",
        );
      const coins = roll(150, 450);
      await tx
        .update(coinAccount)
        .set({ crates: acc.crates - 1 })
        .where(eq(coinAccount.memberId, id));
      await addWallet(tx, id, coins);
      const lines = [`💰 **${fmt(coins)}** 🪙`];
      if (Math.random() < 0.35) {
        const rarity = pickRarity("UNCOMMON");
        const c = randomCreature(rarity);
        const isNew = await addCreature(tx, id, c.id);
        lines.push(
          `${label(c)} *(${rarity.toLowerCase()})*${isNew ? " 🆕" : ""}`,
        );
      }
      return {
        ok: true,
        tone: lines.length > 1 ? "jackpot" : "win",
        title: "📦 CRATE OPENED",
        text: `${lines.join("\n")}\n\n${acc.crates - 1} crate${acc.crates - 1 === 1 ? "" : "s"} left`,
      };
    });
  },

  async zoo(
    id: string,
  ): Promise<{ rows: Owned[]; team: Owned[]; crates: number }> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rows = await owned(tx, id);
      return { rows, team: teamRows(acc, rows), crates: acc.crates };
    });
  },

  async sell(id: string, rarity: Rarity | null): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      await one(tx, id);
      const rows = (await owned(tx, id)).filter((r) => r.count > 1);
      let total = 0;
      let sold = 0;
      for (const r of rows) {
        const c = byId(r.creature);
        if (!c || (rarity ? c.rarity !== rarity : c.rarity === "LEGENDARY"))
          continue;
        const extra = r.count - 1;
        total += extra * CREATURE_SELL[c.rarity];
        sold += extra;
        await tx
          .update(coinCreature)
          .set({ count: 1 })
          .where(eq(coinCreature.id, r.id));
      }
      if (!sold) {
        return refused(
          "Nothing to sell",
          "Only duplicates are sold, you always keep one of each. Legendaries only sell when you pick that rarity.",
        );
      }
      await addWallet(tx, id, total);
      return {
        ok: true,
        tone: "win",
        title: `💰 SOLD ${sold} DUPLICATE${sold === 1 ? "" : "S"}  +${fmt(total)} 🪙`,
        text: "One of every creature stays in your zoo.",
      };
    });
  },

  async setTeam(id: string, names: string[] | "auto"): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const rows = await owned(tx, id);
      if (!rows.length) return refused("No creatures yet", "Go /hunt first.");
      let picked: Owned[];
      if (names === "auto") {
        picked = [...rows]
          .sort((a, b) => power(b) - power(a))
          .slice(0, TEAM_SIZE);
      } else {
        picked = [];
        for (const name of names.slice(0, TEAM_SIZE)) {
          const q = name.trim().toLowerCase().replace(/\s+/g, "");
          const row = rows.find((r) => {
            const c = byId(r.creature);
            return (
              c &&
              (c.id === q ||
                c.name.toLowerCase().replace(/\s+/g, "").includes(q))
            );
          });
          if (!row)
            return refused(
              "Not in your zoo",
              `You don't own anything called **${name.trim()}**.`,
            );
          if (!picked.includes(row)) picked.push(row);
        }
      }
      await tx
        .update(coinAccount)
        .set({ team: picked.map((r) => r.creature).join(",") })
        .where(eq(coinAccount.memberId, id));
      const fighters = picked
        .map(fighter)
        .filter((f): f is Fighter => Boolean(f));
      return {
        ok: true,
        tone: "info",
        title: "⚔️ TEAM SET",
        text: fighters
          .map((f) => `${label(f.creature)} Lv${f.level}  ❤️${f.hp} ⚔️${f.atk}`)
          .join("\n"),
      };
    });
  },

  async battle(id: string, opponentId: string | null): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const now = Date.now();
      const next = acc.lastBattleAt + BATTLE_COOLDOWN_MS;
      if (next > now)
        return refused(
          "⏳ Your team is resting",
          `Battle again ${readyAt(next)}.`,
        );
      const mineRows = teamRows(acc, await owned(tx, id));
      const mine = mineRows
        .map(fighter)
        .filter((f): f is Fighter => Boolean(f));
      if (!mine.length)
        return refused("No team", "Go /hunt to catch creatures first.");

      let theirs: Fighter[];
      let theirRows: Owned[] = [];
      if (opponentId) {
        const opp = await one(tx, opponentId);
        theirRows = teamRows(opp, await owned(tx, opponentId));
        theirs = theirRows.map(fighter).filter((f): f is Fighter => Boolean(f));
        if (!theirs.length)
          return refused(
            "No opponent team",
            `<@${opponentId}> has no creatures yet.`,
          );
      } else {
        theirs = wildTeam(mine);
      }
      await tx
        .update(coinAccount)
        .set({ lastBattleAt: now })
        .where(eq(coinAccount.memberId, id));

      const { aWins, log } = simulate(mine, theirs);
      const lines = [
        `**You** ${teamLine(mine)}`,
        `**${opponentId ? "Them" : "Wild"}** ${teamLine(theirs)}`,
        "",
        ...log.slice(-6),
      ];
      let title: string;
      if (opponentId) {
        const winner = aWins ? id : opponentId;
        const winRows = aWins ? mineRows : theirRows;
        await grantXp(
          tx,
          winner,
          winRows.map((r) => r.creature),
          15,
        );
        title = aWins ? "⚔️ YOU WIN THE DUEL" : "💀 YOU LOST THE DUEL";
        lines.push("", `<@${winner}>'s team gained 15 XP.`);
      } else {
        const avgRank =
          mine.reduce((s, f) => s + RANK[f.creature.rarity], 0) / mine.length;
        const coins = aWins
          ? Math.round(roll(60, 160) * (1 + avgRank * 0.4))
          : 0;
        await grantXp(
          tx,
          id,
          mineRows.map((r) => r.creature),
          aWins ? 20 : 8,
        );
        if (coins) await addWallet(tx, id, coins);
        title = aWins ? `⚔️ VICTORY  +${fmt(coins)} 🪙` : "💀 DEFEAT";
        lines.push("", `Your team gained ${aWins ? 20 : 8} XP.`);
      }
      if (aWins) {
        const quest = await advanceQuest(tx, id, "battle");
        if (quest) lines.push(quest);
      }
      return {
        ok: true,
        tone: aWins ? "win" : "lose",
        title,
        text: lines.join("\n"),
      };
    });
  },

  // Gifts one duplicate. The giver always keeps one, and only so many a day.
  async give(from: string, to: string, name: string): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const rows = await lock(tx, [from, to]);
      const me = rows.get(from);
      if (!me) throw new Error("coin account missing after upsert");
      const giftsToday = me.giftDay === today() ? me.giftsToday : 0;
      if (giftsToday >= GIFTS_PER_DAY) {
        return refused(
          "🎁 Gift limit",
          `You can gift **${GIFTS_PER_DAY}** creatures a day.`,
        );
      }
      const q = name.trim().toLowerCase().replace(/\s+/g, "");
      const row = (await owned(tx, from)).find((r) => {
        const c = byId(r.creature);
        return (
          c &&
          (c.id === q || c.name.toLowerCase().replace(/\s+/g, "").includes(q))
        );
      });
      const c = row ? byId(row.creature) : undefined;
      if (!row || !c)
        return refused(
          "Not in your zoo",
          `You don't own anything called **${name.trim()}**.`,
        );
      if (row.count < 2) {
        return refused(
          "Last one",
          `You only have one ${label(c)}, gifts come from duplicates.`,
        );
      }
      await tx
        .update(coinCreature)
        .set({ count: row.count - 1 })
        .where(eq(coinCreature.id, row.id));
      await addCreature(tx, to, c.id);
      await tx
        .update(coinAccount)
        .set({ giftDay: today(), giftsToday: giftsToday + 1 })
        .where(eq(coinAccount.memberId, from));
      return {
        ok: true,
        tone: "win",
        title: `🎁 GIFTED ${label(c)}`,
        text: `<@${from}> gave <@${to}> a **${label(c)}** *(${c.rarity.toLowerCase()})*.`,
        fields: [
          { name: "Gifts today", value: `${giftsToday + 1}/${GIFTS_PER_DAY}` },
        ],
      };
    });
  },

  async hasCreatures(id: string): Promise<boolean> {
    const [row] = await db
      .select({ id: coinCreature.id })
      .from(coinCreature)
      .where(and(eq(coinCreature.memberId, id), gt(coinCreature.count, 0)))
      .limit(1);
    return Boolean(row);
  },
};

export { byId as creatureById, fighter as ownedFighter };
