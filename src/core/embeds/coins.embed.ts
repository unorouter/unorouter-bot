import type { CoinResult, CoinTone } from "@/core/services/coins/coin.service";
import { ButtonIdBuilder } from "@/types/custom-ids";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type User,
} from "discord.js";

const TONE_COLOR: Record<CoinTone, number> = {
  win: 0x00e676,
  lose: 0xff1744,
  jackpot: 0xffd600,
  info: 0xd500f9,
};

export const SPIN_COLOR = 0xff9100;

export function coinEmbed(user: User, result: CoinResult): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(TONE_COLOR[result.tone])
    .setAuthor({ name: user.displayName, iconURL: user.displayAvatarURL() })
    .setTitle(result.title)
    .setDescription(result.text);
  if (result.fields?.length) {
    embed.addFields(result.fields.map((f) => ({ ...f, inline: true })));
  }
  return embed;
}

export function spinEmbed(
  user: User,
  side: string,
  bet: number,
  frame: string,
): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(SPIN_COLOR)
    .setAuthor({ name: user.displayName, iconURL: user.displayAvatarURL() })
    .setTitle(frame)
    .setDescription(
      `**${bet.toLocaleString("en-US")}** coins riding on **${side}**...`,
    );
}

export function flipAgainRow(
  userId: string,
  side: "heads" | "tails",
  bet: number,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.coinflip(userId, side, bet))
      .setLabel(`Flip again (${bet.toLocaleString("en-US")})`)
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.coinflip(userId, side, bet * 2))
      .setLabel(`Double it (${(bet * 2).toLocaleString("en-US")})`)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(
        ButtonIdBuilder.coinflip(
          userId,
          side === "heads" ? "tails" : "heads",
          bet,
        ),
      )
      .setLabel(`Switch to ${side === "heads" ? "tails" : "heads"}`)
      .setStyle(ButtonStyle.Primary),
  );
}
