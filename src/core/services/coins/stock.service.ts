import { db } from "@/lib/db";
import {
  coinCompany,
  coinHolding,
  coinStock,
  coinStockHistory,
} from "@/lib/db-schema";
import {
  addWallet,
  fmt,
  one,
  refused,
  type CoinResult,
  type Tx,
} from "@/core/services/coins/coin.service";
import { logger } from "@/lib/logger";
import { findTextChannel } from "@/shared/utils/channel.utils";
import { EmbedBuilder, type Client } from "discord.js";
import { and, asc, eq, gt, gte, lt } from "drizzle-orm";

export type Company = {
  symbol: string;
  name: string;
  emoji: string;
  start: number;
  // Standard deviation and mean of one tick's log return; 144 ticks a day.
  vol: number;
  drift: number;
  // Set on member founded companies, who earn half of every trade fee.
  ownerId?: string;
};

export const COMPANIES: Company[] = [
  {
    symbol: "TOKN",
    name: "Tokenworks",
    emoji: "🧮",
    start: 100,
    vol: 0.01,
    drift: 0.00005,
  },
  {
    symbol: "PRMT",
    name: "Prompt Labs",
    emoji: "🧪",
    start: 60,
    vol: 0.02,
    drift: 0.00003,
  },
  {
    symbol: "RLAY",
    name: "Relay Express",
    emoji: "🚚",
    start: 40,
    vol: 0.015,
    drift: 0,
  },
  {
    symbol: "GPUF",
    name: "GPU Farms",
    emoji: "🖥️",
    start: 150,
    vol: 0.03,
    drift: 0.00002,
  },
  {
    symbol: "MOON",
    name: "Moonshot AI",
    emoji: "🌙",
    start: 10,
    vol: 0.06,
    drift: -0.0005,
  },
];

const TICK_MS = 10 * 60_000;
const NEWS_CHANCE = 0.05;
const FEE = 0.02;
const MIN_PRICE = 0.5;
const MAX_PRICE = 100_000;
const HISTORY_KEEP_MS = 3 * 86_400_000;

const GOOD_NEWS = [
  "lands a huge enterprise deal",
  "beats every benchmark in a surprise launch",
  "gets a shoutout from a famous influencer",
  "announces record profits",
  "secures a mystery partnership",
];
const BAD_NEWS = [
  "suffers a massive outage",
  "is caught faking its benchmark numbers",
  "loses its biggest customer",
  "CEO posts something unhinged at 3am",
  "gets hit by a lawsuit",
];

const FOUNDED_START = 50;
export const FOUND_PRICE = 15_000;
const MAX_FOUNDED = 10;

export async function allCompanies(): Promise<Company[]> {
  const founded = await db.select().from(coinCompany);
  return [
    ...COMPANIES,
    ...founded.map((c) => ({
      symbol: c.symbol,
      name: c.name,
      emoji: "🏢",
      start: FOUNDED_START,
      vol: c.vol,
      drift: 0,
      ownerId: c.ownerId,
    })),
  ];
}

export async function bySymbol(symbol: string): Promise<Company | undefined> {
  return (await allCompanies()).find((c) => c.symbol === symbol.toUpperCase());
}

function gauss(): number {
  const u = 1 - Math.random();
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function clamp(price: number): number {
  return Math.min(
    MAX_PRICE,
    Math.max(MIN_PRICE, Math.round(price * 100) / 100),
  );
}

export function formatPrice(p: number): string {
  return p.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const BARS = "▁▂▃▄▅▆▇█";

export function sparkline(points: number[]): string {
  if (points.length < 2) return "";
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  return points
    .map(
      (p) =>
        BARS[
          hi === lo ? 3 : Math.round(((p - lo) / (hi - lo)) * (BARS.length - 1))
        ],
    )
    .join("");
}

async function prices(): Promise<Map<string, number>> {
  const rows = await db.select().from(coinStock);
  const map = new Map(rows.map((r) => [r.symbol, r.price]));
  const missing = (await allCompanies()).filter((c) => !map.has(c.symbol));
  if (missing.length) {
    const now = Date.now();
    await db
      .insert(coinStock)
      .values(
        missing.map((c) => ({
          symbol: c.symbol,
          price: c.start,
          updatedAt: now,
        })),
      )
      .onConflictDoNothing();
    for (const c of missing) map.set(c.symbol, c.start);
  }
  return map;
}

async function payFounder(
  tx: Tx,
  company: Company,
  trader: string,
  fee: number,
) {
  if (!company.ownerId || company.ownerId === trader) return;
  await one(tx, company.ownerId);
  await addWallet(tx, company.ownerId, Math.floor(fee / 2));
}

export const StockService = {
  async found(
    id: string,
    rawSymbol: string,
    rawName: string,
  ): Promise<CoinResult> {
    const symbol = rawSymbol.trim().toUpperCase();
    const name = rawName.trim().replace(/\s+/g, " ");
    if (!/^[A-Z]{3,5}$/.test(symbol)) {
      return refused("Bad ticker", "Use 3 to 5 letters, like **NOVA**.");
    }
    if (!/^[\p{L}\p{N} '&.-]{3,30}$/u.test(name)) {
      return refused("Bad name", "3 to 30 letters, numbers, spaces or ' & . -");
    }
    const existing = await allCompanies();
    if (existing.some((c) => c.symbol === symbol)) {
      return refused("Ticker taken", `**${symbol}** is already listed.`);
    }
    if (existing.some((c) => c.ownerId === id)) {
      return refused("One per founder", "You already run a company.");
    }
    if (existing.filter((c) => c.ownerId).length >= MAX_FOUNDED) {
      return refused(
        "Market full",
        `Only ${MAX_FOUNDED} member companies can be listed at once.`,
      );
    }
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      if (acc.wallet < FOUND_PRICE) {
        return refused(
          "Not enough coins",
          `Founding a company costs **${fmt(FOUND_PRICE)}** 🪙.`,
        );
      }
      await addWallet(tx, id, -FOUND_PRICE);
      const vol = 0.02 + Math.random() * 0.02;
      await tx.insert(coinCompany).values({ symbol, name, ownerId: id, vol });
      await tx
        .insert(coinStock)
        .values({ symbol, price: FOUNDED_START, updatedAt: Date.now() })
        .onConflictDoNothing();
      return {
        ok: true,
        tone: "jackpot",
        title: `🏢 ${symbol} IS LISTED`,
        text: `**${name}** goes public at **${FOUNDED_START}** 🪙 a share. You earn half of the fee on every trade other people make in ${symbol}.`,
        fields: [{ name: "Wallet", value: fmt(acc.wallet - FOUND_PRICE) }],
      };
    });
  },

  prices,

  async board(): Promise<
    Array<{ company: Company; price: number; changePct: number; spark: string }>
  > {
    const current = await prices();
    const since = Date.now() - 86_400_000;
    const history = await db
      .select()
      .from(coinStockHistory)
      .where(gte(coinStockHistory.at, since))
      .orderBy(asc(coinStockHistory.at));
    return (await allCompanies()).map((company) => {
      const price = current.get(company.symbol) ?? company.start;
      const points = history
        .filter((h) => h.symbol === company.symbol)
        .map((h) => h.price);
      const step = Math.max(1, Math.ceil(points.length / 16));
      const sampled = points.filter((_, i) => i % step === 0);
      sampled.push(price);
      const first = points[0] ?? price;
      return {
        company,
        price,
        changePct: ((price - first) / first) * 100,
        spark: sparkline(sampled),
      };
    });
  },

  // Moves every price once per TICK_MS. The stored timestamp is the guard, so a
  // restart or a second check in the same window does nothing.
  async tick(client: Client): Promise<void> {
    const companies = await allCompanies();
    const current = await prices();
    const [row] = await db
      .select({ at: coinStock.updatedAt })
      .from(coinStock)
      .limit(1);
    const now = Date.now();
    if (row && now - row.at < TICK_MS) return;

    const news =
      Math.random() < NEWS_CHANCE
        ? {
            company: companies[Math.floor(Math.random() * companies.length)]!,
            good: Math.random() < 0.5,
            size: 0.15 + Math.random() * 0.25,
          }
        : null;

    const moved: Array<{ symbol: string; price: number }> = [];
    for (const c of companies) {
      const old = current.get(c.symbol) ?? c.start;
      let next = old * Math.exp(c.drift + c.vol * gauss());
      if (news?.company.symbol === c.symbol)
        next = old * (news.good ? 1 + news.size : 1 - news.size);
      moved.push({ symbol: c.symbol, price: clamp(next) });
    }
    await db.transaction(async (tx) => {
      for (const m of moved) {
        await tx
          .update(coinStock)
          .set({ price: m.price, updatedAt: now })
          .where(
            and(
              eq(coinStock.symbol, m.symbol),
              lt(coinStock.updatedAt, now - TICK_MS + 1000),
            ),
          );
      }
      await tx
        .insert(coinStockHistory)
        .values(moved.map((m) => ({ ...m, at: now })));
      await tx
        .delete(coinStockHistory)
        .where(lt(coinStockHistory.at, now - HISTORY_KEEP_MS));
    });

    if (!news) return;
    const after =
      moved.find((m) => m.symbol === news.company.symbol)?.price ?? 0;
    const headline = news.good
      ? GOOD_NEWS[Math.floor(Math.random() * GOOD_NEWS.length)]!
      : BAD_NEWS[Math.floor(Math.random() * BAD_NEWS.length)]!;
    const pct = Math.round(news.size * 100);
    for (const guild of client.guilds.cache.values()) {
      const games = findTextChannel(guild, "games");
      if (!games) continue;
      await games
        .send({
          embeds: [
            new EmbedBuilder()
              .setColor(news.good ? 0x00e676 : 0xff1744)
              .setTitle(
                `${news.good ? "📈" : "📉"} BREAKING  ${news.company.emoji} ${news.company.symbol} ${news.good ? "+" : "-"}${pct}%`,
              )
              .setDescription(
                `**${news.company.name}** ${headline}. Now **${formatPrice(after)}** 🪙 a share.\nTrade with /invest, check the board with /stocks.`,
              ),
          ],
        })
        .catch((e) =>
          logger.warn("Market news send failed", { error: String(e) }),
        );
    }
  },

  async buy(
    id: string,
    symbol: string,
    budget: number | "all",
  ): Promise<CoinResult> {
    const company = await bySymbol(symbol);
    if (!company) return refused("Unknown stock", "Pick one from /stocks.");
    const price = (await prices()).get(company.symbol) ?? company.start;
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const spend =
        budget === "all" ? acc.wallet : Math.min(budget, acc.wallet);
      const shares = Math.floor(spend / (price * (1 + FEE)));
      if (shares < 1) {
        return refused(
          "Not enough coins",
          `One ${company.symbol} share costs about **${formatPrice(price * (1 + FEE))}** 🪙 with the fee, you have **${fmt(acc.wallet)}** in your wallet.`,
        );
      }
      const cost = Math.ceil(shares * price);
      const fee = Math.ceil(cost * FEE);
      await addWallet(tx, id, -(cost + fee));
      await payFounder(tx, company, id, fee);
      const [held] = await tx
        .select()
        .from(coinHolding)
        .where(
          and(
            eq(coinHolding.memberId, id),
            eq(coinHolding.symbol, company.symbol),
          ),
        );
      const total = (held?.shares ?? 0) + shares;
      const avg = ((held?.shares ?? 0) * (held?.avgCost ?? 0) + cost) / total;
      await tx
        .insert(coinHolding)
        .values({
          memberId: id,
          symbol: company.symbol,
          shares: total,
          avgCost: avg,
        })
        .onConflictDoUpdate({
          target: [coinHolding.memberId, coinHolding.symbol],
          set: { shares: total, avgCost: avg },
        });
      return {
        ok: true,
        tone: "info",
        title: `📈 BOUGHT ${fmt(shares)} ${company.emoji} ${company.symbol}`,
        text: `At **${formatPrice(price)}** 🪙 a share. Sell with /invest sell when it moons.`,
        fields: [
          { name: "Cost", value: `${fmt(cost)} + ${fmt(fee)} fee` },
          { name: "You hold", value: `${fmt(total)} shares` },
          { name: "Wallet", value: fmt(acc.wallet - cost - fee) },
        ],
      };
    });
  },

  async sell(
    id: string,
    symbol: string,
    amount: number | "all",
  ): Promise<CoinResult> {
    const company = await bySymbol(symbol);
    if (!company) return refused("Unknown stock", "Pick one from /stocks.");
    const price = (await prices()).get(company.symbol) ?? company.start;
    return db.transaction(async (tx) => {
      await one(tx, id);
      const [held] = await tx
        .select()
        .from(coinHolding)
        .where(
          and(
            eq(coinHolding.memberId, id),
            eq(coinHolding.symbol, company.symbol),
          ),
        )
        .for("update");
      const have = held?.shares ?? 0;
      const shares = amount === "all" ? have : amount;
      if (!held || shares < 1 || shares > have) {
        return refused(
          "Not enough shares",
          `You hold **${fmt(have)}** ${company.symbol}.`,
        );
      }
      const gross = Math.floor(shares * price);
      const fee = Math.ceil(gross * FEE);
      const net = gross - fee;
      const profit = net - Math.round(shares * held.avgCost);
      await addWallet(tx, id, net);
      await payFounder(tx, company, id, fee);
      await tx
        .update(coinHolding)
        .set({
          shares: have - shares,
          avgCost: have - shares > 0 ? held.avgCost : 0,
        })
        .where(eq(coinHolding.id, held.id));
      return {
        ok: true,
        tone: profit > 0 ? (profit >= 1000 ? "jackpot" : "win") : "lose",
        title: `${profit >= 0 ? "💰" : "💸"} SOLD ${fmt(shares)} ${company.emoji} ${company.symbol}  ${profit >= 0 ? "+" : ""}${fmt(profit)} 🪙`,
        text: `At **${formatPrice(price)}** 🪙 a share, you paid **${formatPrice(held.avgCost)}** on average.`,
        fields: [
          { name: "Got", value: `${fmt(net)} (after ${fmt(fee)} fee)` },
          { name: "Still hold", value: `${fmt(have - shares)} shares` },
        ],
      };
    });
  },

  async portfolio(id: string) {
    const companies = await allCompanies();
    const current = await prices();
    const rows = await db
      .select()
      .from(coinHolding)
      .where(and(eq(coinHolding.memberId, id), gt(coinHolding.shares, 0)));
    return rows.map((r) => {
      const price = current.get(r.symbol) ?? 0;
      return {
        company: companies.find((c) => c.symbol === r.symbol),
        shares: r.shares,
        avgCost: r.avgCost,
        price,
        value: Math.floor(r.shares * price),
        profit: Math.floor(r.shares * (price - r.avgCost)),
      };
    });
  },
};
