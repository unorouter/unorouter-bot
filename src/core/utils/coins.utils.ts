import { coinEmbed } from "@/core/embeds/coins.embed";
import type { CoinResult } from "@/core/services/coins/coin.service";
import { findTextChannel } from "@/shared/utils/channel.utils";
import {
  ButtonInteraction,
  CommandInteraction,
  MessageFlags,
} from "discord.js";

const GAMES_CHANNEL = "games";

// Keeps the games out of the chat channels. Without a games channel they run anywhere.
export async function inGamesChannel(
  interaction: CommandInteraction,
): Promise<boolean> {
  const games = interaction.guild
    ? findTextChannel(interaction.guild, GAMES_CHANNEL)
    : null;
  if (!games || interaction.channelId === games.id) return true;
  await interaction.reply({
    content: `🎰 Coin games are played in <#${games.id}>.`,
    flags: [MessageFlags.Ephemeral],
  });
  return false;
}

export async function answer(
  interaction: CommandInteraction | ButtonInteraction,
  result: CoinResult,
  ping: string[] = [],
): Promise<void> {
  await interaction.reply({
    embeds: [coinEmbed(interaction.user, result)],
    allowedMentions: { users: result.ok ? ping : [] },
    flags: result.ok ? [] : [MessageFlags.Ephemeral],
  });
}

export async function sendRefusal(
  interaction: CommandInteraction | ButtonInteraction,
  title: string,
  text: string,
): Promise<void> {
  await answer(interaction, { ok: false, tone: "info", title, text });
}
