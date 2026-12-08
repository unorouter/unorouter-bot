import { coinEmbed } from "@/core/embeds/coins.embed";
import {
  CREATURES,
  RARITIES,
  RODS,
  creatureStats,
  type Rarity,
} from "@/core/services/coins/coin.data";
import { CoinService, fmt } from "@/core/services/coins/coin.service";
import {
  CreatureService,
  creatureById,
} from "@/core/services/coins/creature.service";
import { LotteryService } from "@/core/services/coins/lottery.service";
import {
  answer,
  asUser,
  inGamesChannel,
  sendRefusal,
} from "@/core/utils/coins.utils";
import {
  ButtonIdBuilder,
  ButtonIdPattern,
  ButtonIdPrefix,
} from "@/types/custom-ids";
import {
  ActionRowBuilder,
  ApplicationCommandOptionType,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  CommandInteraction,
  EmbedBuilder,
  GuildMember,
  MessageFlags,
  User,
} from "discord.js";
import {
  ButtonComponent,
  Discord,
  Slash,
  SlashChoice,
  SlashOption,
} from "discordx";

const RARITY_ICON: Record<Rarity, string> = {
  COMMON: "⚪",
  UNCOMMON: "🟢",
  RARE: "🔵",
  EPIC: "🟣",
  LEGENDARY: "🟡",
};

function isRarity(v: string): v is Rarity {
  return RARITIES.some((r) => r === v);
}

@Discord()
export class CoinCreaturesCommand {
  @Slash({
    name: "hunt",
    description: "Go hunting for creatures",
    dmPermission: false,
  })
  async hunt(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await CreatureService.hunt(interaction.user.id));
  }

  @Slash({
    name: "crate",
    description: "Open a crate found while hunting",
    dmPermission: false,
  })
  async crate(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(
      interaction,
      await CreatureService.openCrate(interaction.user.id),
    );
  }

  @Slash({
    name: "zoo",
    description: "Your creature collection",
    dmPermission: false,
  })
  async zoo(
    @SlashOption({
      name: "user",
      description: "Whose zoo (default you)",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked: User | GuildMember | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const target = picked ? asUser(picked) : interaction.user;
    const view = await CreatureService.zoo(target.id);
    const owned = new Map(view.rows.map((r) => [r.creature, r]));
    const lines = RARITIES.map((rarity) => {
      const cells = CREATURES.filter((c) => c.rarity === rarity).map((c) => {
        const row = owned.get(c.id);
        if (!row) return "❔";
        return `${c.emoji}${row.count > 1 ? `x${row.count}` : ""} Lv${creatureStats(c, row.xp).level}`;
      });
      return `${RARITY_ICON[rarity]} **${rarity.toLowerCase()}**  ${cells.join("  ")}`;
    });
    const team = view.team
      .map((r) => {
        const c = creatureById(r.creature);
        if (!c) return null;
        const s = creatureStats(c, r.xp);
        return `${c.emoji} ${c.name} Lv${s.level}  ❤️${s.hp} ⚔️${s.atk}`;
      })
      .filter(Boolean);
    const embed = new EmbedBuilder()
      .setColor(0x00e676)
      .setAuthor({
        name: target.displayName,
        iconURL: target.displayAvatarURL(),
      })
      .setTitle(`🦊 ZOO  ${view.rows.length}/${CREATURES.length} creatures`)
      .setDescription(lines.join("\n"))
      .addFields(
        {
          name: "⚔️ Team",
          value: team.length ? team.join("\n") : "No creatures yet, go /hunt.",
        },
        { name: "📦 Crates", value: fmt(view.crates), inline: true },
      );
    await interaction.reply({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
  }

  @Slash({
    name: "sell",
    description:
      "Sell duplicate creatures for coins, one of each is always kept",
    dmPermission: false,
  })
  async sell(
    @SlashChoice(...RARITIES.map((r) => ({ name: r.toLowerCase(), value: r })))
    @SlashOption({
      name: "rarity",
      description: "Only this rarity (default every rarity except legendary)",
      required: false,
      type: ApplicationCommandOptionType.String,
    })
    rarity: string | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const pick = rarity && isRarity(rarity) ? rarity : null;
    await answer(
      interaction,
      await CreatureService.sell(interaction.user.id, pick),
    );
  }

  @Slash({
    name: "team",
    description: "Pick up to 3 creatures to fight for you",
    dmPermission: false,
  })
  async team(
    @SlashOption({
      name: "creatures",
      description:
        "Up to 3 names separated by commas, e.g. wolf, fox, bee. Empty picks your strongest.",
      required: false,
      type: ApplicationCommandOptionType.String,
    })
    names: string | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const result = await CreatureService.setTeam(
      interaction.user.id,
      names?.trim() ? names.split(",").filter((n) => n.trim()) : "auto",
    );
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ButtonIdBuilder.teamAuto(interaction.user.id))
        .setLabel("Auto pick strongest")
        .setEmoji("✨")
        .setStyle(ButtonStyle.Primary),
    );
    await interaction.reply({
      embeds: [coinEmbed(interaction.user, result)],
      components: result.ok ? [row] : [],
      flags: result.ok ? [] : [MessageFlags.Ephemeral],
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.TeamAuto })
  async teamAuto(interaction: ButtonInteraction) {
    const owner = interaction.customId.slice(
      `${ButtonIdPrefix.TeamAuto}:`.length,
    );
    if (owner !== interaction.user.id) {
      await interaction.reply({
        content: "Not your team.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    const result = await CreatureService.setTeam(owner, "auto");
    await interaction.update({ embeds: [coinEmbed(interaction.user, result)] });
  }

  @Slash({
    name: "battle",
    description: "Fight a wild team, or duel another member's team",
    dmPermission: false,
  })
  async battle(
    @SlashOption({
      name: "user",
      description:
        "Duel this member's team instead of a wild one (no coins, XP only)",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked: User | GuildMember | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const opponent = picked ? asUser(picked) : null;
    if (opponent && (opponent.bot || opponent.id === interaction.user.id)) {
      await sendRefusal(
        interaction,
        "🙃 Nice try",
        "Pick someone else to duel.",
      );
      return;
    }
    await answer(
      interaction,
      await CreatureService.battle(interaction.user.id, opponent?.id ?? null),
      opponent ? [opponent.id] : [],
    );
  }

  @Slash({
    name: "checklist",
    description: "What you can still do today in the games",
    dmPermission: false,
  })
  async checklist(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const id = interaction.user.id;
    const [acc, aquarium, lottery] = await Promise.all([
      CoinService.get(id),
      CoinService.aquarium(id),
      LotteryService.status(id),
    ]);
    const now = Date.now();
    const rod = RODS[acc.rod] ?? RODS[0]!;
    const ready = (at: number) =>
      at <= now ? "✅ ready" : `⏳ <t:${Math.floor(at / 1000)}:R>`;
    const lines = [
      `🎁 /daily  ${ready(acc.lastDailyAt + 20 * 3_600_000)}`,
      `📜 /quest  ${acc.questDone ? "✅ done" : `${acc.questProgress}/${acc.questTarget}`}`,
      `🎣 /fish  ${ready(acc.lastFishAt + rod.cooldownMin * 60_000)}`,
      `🏹 /hunt  ${ready(acc.lastHuntAt + 90_000)}`,
      `⚔️ /battle  ${ready(acc.lastBattleAt + 120_000)}`,
      `🐠 /aquarium  ${aquarium.pending > 0 ? `💰 ${fmt(aquarium.pending)} to collect` : "nothing yet"}`,
      `📦 /crate  ${acc.crates ? `${acc.crates} to open` : "none"}`,
      `🎟️ /lottery  ${lottery.mine ? `${lottery.mine} tickets in` : "no tickets yet"}, pot ${fmt(lottery.pot)}`,
    ];
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0xd500f9)
          .setAuthor({
            name: interaction.user.displayName,
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setTitle("📋 TODAY'S CHECKLIST")
          .setDescription(lines.join("\n")),
      ],
      flags: [MessageFlags.Ephemeral],
    });
  }
}
