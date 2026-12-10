import { coinEmbed } from "@/core/embeds/coins.embed";
import { fmt, readyAt } from "@/core/services/coins/coin.service";
import {
  MAX_PER_TIER,
  MiningService,
  RIGS,
  STORAGE_HOURS,
} from "@/core/services/coins/mining.service";
import { inGamesChannel } from "@/core/utils/coins.utils";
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
  type User,
} from "discord.js";
import { ButtonComponent, Discord, Slash } from "discordx";

async function shopView(user: User) {
  const farm = await MiningService.farm(user.id);
  const owned = new Map(farm.rows.map((r) => [r.tier, r.count]));
  const lines = RIGS.map((r, tier) => {
    const have = owned.get(tier) ?? 0;
    return `${r.emoji} **${r.name}** ${fmt(r.price)} 🪙, mines **${fmt(r.perHour)}**/h, you own ${have}/${MAX_PER_TIER}`;
  });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    RIGS.map((r, tier) =>
      new ButtonBuilder()
        .setCustomId(ButtonIdBuilder.rigBuy(tier))
        .setEmoji(r.emoji)
        .setLabel(fmt(r.price))
        .setStyle(ButtonStyle.Success)
        .setDisabled((owned.get(tier) ?? 0) >= MAX_PER_TIER),
    ),
  );
  return {
    embeds: [
      new EmbedBuilder()
        .setColor(0x00e5ff)
        .setTitle("🏪 GPU SHOP")
        .setDescription(
          `${lines.join("\n")}\n\nRigs mine coins every hour. Storage holds ${STORAGE_HOURS} hours, then collect with /mining.`,
        )
        .addFields(
          { name: "👛 Wallet", value: fmt(farm.wallet), inline: true },
          {
            name: "⛏️ Your farm",
            value: `${fmt(farm.perHour)}/h`,
            inline: true,
          },
        ),
    ],
    components: [row],
  };
}

@Discord()
export class CoinMiningCommand {
  @Slash({
    name: "rigs",
    description: "Buy GPU rigs that mine coins every hour",
    dmPermission: false,
  })
  async rigs(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await interaction.reply({
      ...(await shopView(interaction.user)),
      flags: [MessageFlags.Ephemeral],
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.RigBuy })
  async buy(interaction: ButtonInteraction) {
    const tier = Number(
      interaction.customId.slice(`${ButtonIdPrefix.RigBuy}:`.length),
    );
    const result = await MiningService.buy(interaction.user.id, tier);
    await interaction.update(await shopView(interaction.user));
    await interaction.followUp({
      embeds: [coinEmbed(interaction.user, result)],
      flags: result.ok ? [] : [MessageFlags.Ephemeral],
    });
  }

  @Slash({
    name: "mining",
    description: "Your GPU farm and the coins it has mined",
    dmPermission: false,
  })
  async mining(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const farm = await MiningService.farm(interaction.user.id);
    const lines = farm.rows
      .filter((r) => r.count > 0)
      .map((r) => {
        const rig = RIGS[r.tier];
        return rig
          ? `${rig.emoji} ${rig.name} x${r.count}  ${fmt(rig.perHour * r.count)}/h`
          : null;
      })
      .filter(Boolean);
    const full =
      farm.fullAt && farm.fullAt > Date.now()
        ? `Storage full ${readyAt(farm.fullAt)}`
        : "Storage is full, collect now";
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ButtonIdBuilder.miningCollect(interaction.user.id))
        .setLabel(`Collect ${fmt(farm.pending)}`)
        .setEmoji("💰")
        .setStyle(ButtonStyle.Success)
        .setDisabled(farm.pending <= 0),
    );
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x00e676)
          .setAuthor({
            name: interaction.user.displayName,
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setTitle(`⛏️ GPU FARM  ${fmt(farm.perHour)}/h`)
          .setDescription(
            lines.length
              ? `${lines.join("\n")}\n\n${farm.perHour ? full : ""}`
              : "No rigs yet. Buy your first with /rigs.",
          )
          .addFields({
            name: "📦 Mined",
            value: `${fmt(farm.pending)} 🪙`,
            inline: true,
          }),
      ],
      components: lines.length ? [row] : [],
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.MiningCollect })
  async collect(interaction: ButtonInteraction) {
    const owner = interaction.customId.slice(
      `${ButtonIdPrefix.MiningCollect}:`.length,
    );
    if (owner !== interaction.user.id) {
      await interaction.reply({
        content: "⛏️ Not your farm, open yours with /mining.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    const result = await MiningService.collect(owner);
    await interaction.update({ components: [] });
    await interaction.followUp({
      embeds: [coinEmbed(interaction.user, result)],
      flags: result.ok ? [] : [MessageFlags.Ephemeral],
    });
  }
}
