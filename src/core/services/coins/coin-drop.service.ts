import { CoinService, fmt, roll } from "@/core/services/coins/coin.service";
import { RUSH_MULTIPLIER, weekendRush } from "@/core/services/coins/coin.data";
import { logger } from "@/lib/logger";
import { ButtonIdBuilder } from "@/types/custom-ids";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type Message,
} from "discord.js";

// Drops land only where people actually talk.
const DROP_CHANNELS = /general|chat|games/i;
const MIN_GAP_MS = 20 * 60_000;
const MIN_AUTHORS = 3;
const EXPIRE_MS = 2 * 60_000;

type Meter = {
  count: number;
  target: number;
  authors: Set<string>;
  lastDrop: number;
};
type Drop = { amount: number; golden: boolean; claimed: boolean };

const meters = new Map<string, Meter>();
const drops = new Map<number, Drop>();
let nextDropId = 1;

function freshMeter(lastDrop: number): Meter {
  return { count: 0, target: roll(40, 80), authors: new Set(), lastDrop };
}

function dropEmbed(drop: Drop, footer: string): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(drop.golden ? 0xffd600 : 0x00e5ff)
    .setTitle(
      drop.golden
        ? "🌟 A GOLDEN CHEST APPEARED"
        : "🎁 A TREASURE CHEST DROPPED",
    )
    .setDescription(
      `Somebody grab it, first click takes **${fmt(drop.amount)}** 🪙`,
    )
    .setFooter({ text: footer });
}

export const CoinDropService = {
  async onMessage(message: Message): Promise<void> {
    if (message.author.bot || !message.guild) return;
    const name = "name" in message.channel ? (message.channel.name ?? "") : "";
    if (!DROP_CHANNELS.test(name)) return;

    const meter = meters.get(message.guild.id) ?? freshMeter(0);
    meters.set(message.guild.id, meter);
    meter.count++;
    meter.authors.add(message.author.id);
    if (
      meter.count < meter.target ||
      meter.authors.size < MIN_AUTHORS ||
      Date.now() - meter.lastDrop < MIN_GAP_MS
    ) {
      return;
    }
    meters.set(message.guild.id, freshMeter(Date.now()));

    const golden = Math.random() < 0.08;
    const amount =
      (golden ? roll(1500, 3000) : roll(150, 500)) *
      (weekendRush() ? RUSH_MULTIPLIER : 1);
    const id = nextDropId++;
    const drop = { amount, golden, claimed: false };
    drops.set(id, drop);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ButtonIdBuilder.drop(id))
        .setLabel("Grab it")
        .setEmoji("✋")
        .setStyle(ButtonStyle.Success),
    );
    const channel = message.channel;
    if (!channel.isSendable()) return;
    const sent = await channel
      .send({
        embeds: [
          dropEmbed(drop, "Chatting here fills the meter for the next one"),
        ],
        components: [row],
      })
      .catch((e: unknown) => {
        logger.warn("Coin drop send failed", { error: String(e) });
        return null;
      });
    if (!sent) return;

    setTimeout(() => {
      if (drop.claimed) return;
      drops.delete(id);
      void sent
        .edit({
          embeds: [
            dropEmbed(
              drop,
              "Nobody grabbed it in time, it sank back into the sea",
            ).setColor(0x546e7a),
          ],
          components: [],
        })
        .catch(() => {});
    }, EXPIRE_MS);
  },

  async grab(interaction: ButtonInteraction, id: number): Promise<void> {
    const drop = drops.get(id);
    if (!drop || drop.claimed) {
      await interaction.reply({
        content: "Too slow, somebody already took it.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    // Claimed before any await, so a second click in the same tick loses.
    drop.claimed = true;
    drops.delete(id);
    // Acknowledge first: the payout transaction can outlast Discord's 3 second window.
    await interaction.deferUpdate();
    const quest = await CoinService.credit(
      interaction.user.id,
      drop.amount,
      "drop",
    );
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(drop.golden ? 0xffd600 : 0x00e676)
          .setTitle(
            `${drop.golden ? "🌟" : "🎁"} GRABBED  +${fmt(drop.amount)} 🪙`,
          )
          .setDescription(
            `<@${interaction.user.id}> was the fastest hand in the server.${quest ? `\n${quest}` : ""}`,
          ),
      ],
      components: [],
      allowedMentions: { parse: [] },
    });
  },
};
