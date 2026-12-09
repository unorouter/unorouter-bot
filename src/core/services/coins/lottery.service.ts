import { db } from "@/lib/db";
import { coinLotteryDraw, coinLotteryTicket } from "@/lib/db-schema";
import {
  addWallet,
  fmt,
  one,
  refused,
  today,
  type CoinResult,
} from "@/core/services/coins/coin.service";
import { logger } from "@/lib/logger";
import { findTextChannel } from "@/shared/utils/channel.utils";
import { EmbedBuilder, type Client } from "discord.js";
import { and, eq, sql } from "drizzle-orm";

export const TICKET_PRICE = 100;
const MAX_TICKETS = 50;
// The house adds this once two people play. With one buyer it was a sure profit.
const HOUSE_BONUS = 1_000;

function potFor(tickets: number, players: number): number {
  return tickets * TICKET_PRICE + (players >= 2 ? HOUSE_BONUS : 0);
}

function yesterday(): string {
  return new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
}

async function dayTotals(day: string) {
  return db
    .select({
      memberId: coinLotteryTicket.memberId,
      tickets: coinLotteryTicket.tickets,
    })
    .from(coinLotteryTicket)
    .where(eq(coinLotteryTicket.day, day));
}

export const LotteryService = {
  async buy(id: string, count: number): Promise<CoinResult> {
    return db.transaction(async (tx) => {
      const acc = await one(tx, id);
      const day = today();
      const [mine] = await tx
        .select({ tickets: coinLotteryTicket.tickets })
        .from(coinLotteryTicket)
        .where(
          and(
            eq(coinLotteryTicket.day, day),
            eq(coinLotteryTicket.memberId, id),
          ),
        );
      const have = mine?.tickets ?? 0;
      if (have + count > MAX_TICKETS) {
        return refused(
          "🎟️ Ticket limit",
          `You can hold **${MAX_TICKETS}** tickets a day and already have **${have}**.`,
        );
      }
      const cost = count * TICKET_PRICE;
      if (acc.wallet < cost) {
        return refused(
          "Not enough coins",
          `${count} ticket${count === 1 ? "" : "s"} cost **${fmt(cost)}** 🪙.`,
        );
      }
      await addWallet(tx, id, -cost);
      await tx
        .insert(coinLotteryTicket)
        .values({ day, memberId: id, tickets: count })
        .onConflictDoUpdate({
          target: [coinLotteryTicket.day, coinLotteryTicket.memberId],
          set: { tickets: sql`${coinLotteryTicket.tickets} + ${count}` },
        });
      const all = await tx
        .select({
          total: sql<number>`coalesce(sum(${coinLotteryTicket.tickets}), 0)::int`,
          players: sql<number>`count(*)::int`,
        })
        .from(coinLotteryTicket)
        .where(eq(coinLotteryTicket.day, day));
      const total = all[0]?.total ?? 0;
      const odds = total ? Math.round(((have + count) / total) * 1000) / 10 : 0;
      return {
        ok: true,
        tone: "info",
        title: `🎟️ BOUGHT ${count} TICKET${count === 1 ? "" : "S"}`,
        text: `Drawn after midnight UTC. Your odds right now are **${odds}%**.`,
        fields: [
          { name: "Your tickets", value: fmt(have + count) },
          {
            name: "Pot",
            value: `${fmt(potFor(total, all[0]?.players ?? 1))} 🪙${(all[0]?.players ?? 1) < 2 ? " (house adds 1,000 once a second player joins)" : ""}`,
          },
        ],
      };
    });
  },

  async status(
    id: string,
  ): Promise<{ mine: number; total: number; pot: number }> {
    const rows = await dayTotals(today());
    const total = rows.reduce((s, r) => s + r.tickets, 0);
    const mine = rows.find((r) => r.memberId === id)?.tickets ?? 0;
    return { mine, total, pot: potFor(total, rows.length) };
  },

  // Draws yesterday once. The draws row is the lock, so a restart never pays twice.
  async drawDue(client: Client): Promise<void> {
    const day = yesterday();
    const rows = await dayTotals(day);
    if (!rows.length) return;
    const total = rows.reduce((s, r) => s + r.tickets, 0);
    let pick = Math.random() * total;
    const winner = rows.find((r) => (pick -= r.tickets) < 0) ?? rows[0]!;
    const pot = potFor(total, rows.length);

    const won = await db.transaction(async (tx) => {
      const claimed = await tx
        .insert(coinLotteryDraw)
        .values({ day, winnerId: winner.memberId, pot })
        .onConflictDoNothing()
        .returning({ day: coinLotteryDraw.day });
      if (!claimed.length) return false;
      await one(tx, winner.memberId);
      await addWallet(tx, winner.memberId, pot);
      return true;
    });
    if (!won) return;

    for (const guild of client.guilds.cache.values()) {
      const games = findTextChannel(guild, "games");
      if (!games) continue;
      await games
        .send({
          content: `<@${winner.memberId}>`,
          embeds: [
            new EmbedBuilder()
              .setColor(0xffd600)
              .setTitle(`🎟️ LOTTERY WINNER  +${fmt(pot)} 🪙`)
              .setDescription(
                `<@${winner.memberId}> won yesterday's pot with **${winner.tickets}** of **${total}** tickets across ${rows.length} player${rows.length === 1 ? "" : "s"}.\nToday's draw is open, grab tickets with /lottery.`,
              ),
          ],
          allowedMentions: { users: [winner.memberId] },
        })
        .catch((e) =>
          logger.warn("Lottery announce failed", { error: String(e) }),
        );
    }
  },
};
