import { EarnService, PLACES } from "@/core/services/coins/earn.service";
import { readyAt } from "@/core/services/coins/coin.service";
import { answer, inGamesChannel, sendRefusal } from "@/core/utils/coins.utils";
import { coinEmbed } from "@/core/embeds/coins.embed";
import {
  ButtonIdBuilder,
  ButtonIdPattern,
  ButtonIdPrefix,
} from "@/types/custom-ids";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  CommandInteraction,
  EmbedBuilder,
  MessageFlags,
} from "discord.js";
import { ButtonComponent, Discord, Slash } from "discordx";

@Discord()
export class CoinEarnCommand {
  @Slash({
    name: "dig",
    description: "Dig for coins and buried treasure (every 5 min)",
    dmPermission: false,
  })
  async dig(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await EarnService.dig(interaction.user.id));
  }

  @Slash({
    name: "work",
    description: "Work a shift for a steady paycheck (every hour)",
    dmPermission: false,
  })
  async work(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await EarnService.work(interaction.user.id));
  }

  @Slash({
    name: "beg",
    description: "Beg strangers for spare coins (every 2 min)",
    dmPermission: false,
  })
  async beg(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await EarnService.beg(interaction.user.id));
  }

  @Slash({
    name: "search",
    description: "Pick a place to search for coins (every 3 min)",
    dmPermission: false,
  })
  async search(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const ready = await EarnService.searchReadyAt(interaction.user.id);
    if (ready > Date.now()) {
      await sendRefusal(
        interaction,
        "⏳ You just searched",
        `Try again ${readyAt(ready)}.`,
      );
      return;
    }
    const places = [...PLACES].sort(() => Math.random() - 0.5).slice(0, 3);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      places.map((p) =>
        new ButtonBuilder()
          .setCustomId(ButtonIdBuilder.search(interaction.user.id, p.id))
          .setLabel(p.name)
          .setEmoji(p.emoji)
          .setStyle(ButtonStyle.Primary),
      ),
    );
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x00e5ff)
          .setAuthor({
            name: interaction.user.displayName,
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setTitle("🔍 WHERE DO YOU SEARCH?")
          .setDescription("Some spots pay, some bite back."),
      ],
      components: [row],
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.Search })
  async searchPick(interaction: ButtonInteraction) {
    const [owner, place] = interaction.customId
      .slice(`${ButtonIdPrefix.Search}:`.length)
      .split(":");
    if (owner !== interaction.user.id || !place) {
      await interaction.reply({
        content: "🔍 Not your search, start one with /search.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    const result = await EarnService.search(owner, place);
    if (!result.ok) {
      await answer(interaction, result);
      return;
    }
    await interaction.update({
      embeds: [coinEmbed(interaction.user, result)],
      components: [],
    });
  }
}
