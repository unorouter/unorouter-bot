import { coinEmbed, flipAgainRow, spinEmbed } from "@/core/embeds/coins.embed";
import {
  BAIT_PRICE,
  CREATURES,
  RARITIES,
  type Rarity,
  RARITY_INCOME,
  RODS,
  RUSH_MULTIPLIER,
  SPECIES,
  BOUNTY_REWARD,
  isoWeek,
  weekendRush,
  weeklyBounty,
} from "@/core/services/coins/coin.data";
import {
  CoinService,
  fmt,
  type CoinResult,
} from "@/core/services/coins/coin.service";
import { answer, asUser, inGamesChannel } from "@/core/utils/coins.utils";
import {
  CreatureService,
  creatureById,
} from "@/core/services/coins/creature.service";
import { LotteryService } from "@/core/services/coins/lottery.service";
import { MiningService } from "@/core/services/coins/mining.service";
import {
  StockService,
  allCompanies,
} from "@/core/services/coins/stock.service";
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

function isRarity(v: string): v is Rarity {
  return RARITIES.some((r) => r === v);
}

const SPIN_FRAMES = ["🪙 Flipping.", "🪙 Flipping..", "🪙 Flipping..."];
const MEDALS = ["🥇", "🥈", "🥉"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The outcome is settled before the spin starts; the frames are only suspense.
async function spin(
  interaction: CommandInteraction | ButtonInteraction,
  side: "heads" | "tails",
  bet: number,
  result: CoinResult,
): Promise<void> {
  for (const frame of SPIN_FRAMES.slice(1)) {
    await sleep(600);
    await interaction.editReply({
      embeds: [spinEmbed(interaction.user, side, bet, frame)],
    });
  }
  await sleep(600);
  await interaction.editReply({
    embeds: [coinEmbed(interaction.user, result)],
    components: [flipAgainRow(interaction.user.id, side, bet)],
  });
}

function parseAmount(raw: string): number | "all" | null {
  if (raw.trim().toLowerCase() === "all") return "all";
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const BAD_AMOUNT: CoinResult = {
  ok: false,
  tone: "info",
  title: "🤔 How many?",
  text: "Give a whole number of coins, or all.",
};

async function shopView(id: string) {
  const acc = await CoinService.get(id);
  const rod = RODS[acc.rod] ?? RODS[0]!;
  const next = RODS[acc.rod + 1];
  const ladder = RODS.map((r, i) => {
    const mark = i === acc.rod ? "▶" : i < acc.rod ? "✅" : "🔒";
    return `${mark} **${r.name}** ${r.price ? `${fmt(r.price)} 🪙` : "free"}  holds ${fmt(r.maxKg)} kg, casts every ${r.cooldownMin} min, ${r.valueMult}x coins${r.luck ? `, ${Math.round(r.luck * 100)}% luck` : ""}`;
  });
  const embed = new EmbedBuilder()
    .setColor(0x00e5ff)
    .setTitle("🏪 THE TACKLE SHOP")
    .setDescription(
      `${ladder.join("\n")}\n\n🪱 **Bait** ${BAIT_PRICE} 🪙 each. Rolls every catch twice and keeps the rarer fish.`,
    )
    .addFields(
      { name: "👛 Wallet", value: fmt(acc.wallet), inline: true },
      { name: "🎣 Your rod", value: rod.name, inline: true },
      { name: "🪱 Bait", value: fmt(acc.bait), inline: true },
    );
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.shop("rod"))
      .setLabel(
        next ? `Buy ${next.name} (${fmt(next.price)})` : "Best rod owned",
      )
      .setEmoji("🎣")
      .setStyle(ButtonStyle.Success)
      .setDisabled(!next),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.shop("bait1"))
      .setLabel(`1 bait (${BAIT_PRICE})`)
      .setEmoji("🪱")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.shop("bait10"))
      .setLabel(`10 bait (${fmt(BAIT_PRICE * 10)})`)
      .setEmoji("🪱")
      .setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row] };
}

@Discord()
export class CoinsCommand {
  @Slash({
    name: "coins",
    description: "Show a coin wallet, bank and progress",
    dmPermission: false,
  })
  async coins(
    @SlashOption({
      name: "user",
      description: "Whose coins (default you)",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked: User | GuildMember | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const target = picked ? asUser(picked) : interaction.user;
    const [view, zoo, lottery, farm, holdings, companies] = await Promise.all([
      CoinService.aquarium(target.id),
      CreatureService.zoo(target.id),
      LotteryService.status(target.id),
      MiningService.farm(target.id),
      StockService.portfolio(target.id),
      allCompanies(),
    ]);
    const acc = view.acc;
    const stocks = holdings.reduce((sum, h) => sum + h.value, 0);
    const company = companies.find((c) => c.ownerId === target.id);
    const team = zoo.team
      .map((r) => creatureById(r.creature)?.emoji)
      .filter(Boolean)
      .join(" ");
    const embed = new EmbedBuilder()
      .setColor(0xd500f9)
      .setAuthor({
        name: target.displayName,
        iconURL: target.displayAvatarURL(),
      })
      .setTitle(`🪙 ${fmt(acc.wallet + acc.bank + stocks)} net worth`)
      .setThumbnail(target.displayAvatarURL())
      .addFields(
        { name: "👛 Wallet", value: fmt(acc.wallet), inline: true },
        { name: "🏦 Bank", value: fmt(acc.bank), inline: true },
        { name: "🔥 Streak", value: `${acc.streak} days`, inline: true },
        {
          name: "🎣 Rod",
          value: (RODS[acc.rod] ?? RODS[0]!).name,
          inline: true,
        },
        {
          name: "🐠 Aquarium",
          value: `${view.rows.length}/${SPECIES.length} species`,
          inline: true,
        },
        { name: "🪱 Bait", value: fmt(acc.bait), inline: true },
        {
          name: "🦊 Zoo",
          value: `${zoo.rows.length}/${CREATURES.length} creatures`,
          inline: true,
        },
        { name: "⚔️ Team", value: team || "none yet", inline: true },
        { name: "📦 Crates", value: fmt(zoo.crates), inline: true },
        { name: "⛏️ Mining", value: `${fmt(farm.perHour)}/h`, inline: true },
        { name: "📈 Stocks", value: `${fmt(stocks)} 🪙`, inline: true },
        {
          name: "🏢 Company",
          value: company ? `${company.symbol} ${company.name}` : "none",
          inline: true,
        },
      )
      .setFooter({
        text: `🎟️ ${lottery.mine} lottery ticket${lottery.mine === 1 ? "" : "s"} today, /checklist for what's ready`,
      });
    await interaction.reply({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
  }

  @Slash({
    name: "daily",
    description: "Claim your daily coins, bigger with a streak",
    dmPermission: false,
  })
  async daily(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await CoinService.daily(interaction.user.id));
  }

  @Slash({
    name: "fish",
    description: "Cast a line, fill your aquarium, chase the legends",
    dmPermission: false,
  })
  async fish(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await CoinService.fish(interaction.user.id));
  }

  @Slash({
    name: "shop",
    description: "Buy better rods and bait",
    dmPermission: false,
  })
  async shop(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await interaction.reply({
      ...(await shopView(interaction.user.id)),
      flags: [MessageFlags.Ephemeral],
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.Shop })
  async buy(interaction: ButtonInteraction) {
    const item = interaction.customId.slice(`${ButtonIdPrefix.Shop}:`.length);
    const id = interaction.user.id;
    const result =
      item === "rod"
        ? await CoinService.buyRod(id)
        : await CoinService.buyBait(id, item === "bait10" ? 10 : 1);
    await interaction.update(await shopView(id));
    // A new rod is worth showing off; bait and refusals stay private.
    await interaction.followUp({
      embeds: [coinEmbed(interaction.user, result)],
      flags: result.ok && item === "rod" ? [] : [MessageFlags.Ephemeral],
    });
  }

  @Slash({
    name: "aquarium",
    description: "Your fish collection and the coins it earns",
    dmPermission: false,
  })
  async aquarium(
    @SlashOption({
      name: "user",
      description: "Whose aquarium (default you)",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked: User | GuildMember | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const target = picked ? asUser(picked) : interaction.user;
    const view = await CoinService.aquarium(target.id);
    const owned = new Map(view.rows.map((r) => [r.species, r]));
    const lines = SPECIES.map((s) => {
      const row = owned.get(s.id);
      if (!row) return `❔ ??? *(${s.rarity.toLowerCase()})*`;
      return `${s.emoji} **${s.name}** best ${(row.bestGrams / 1000).toFixed(2)} kg, caught ${row.caught}x, +${RARITY_INCOME[s.rarity]}/h`;
    });
    const complete = view.rows.filter(
      (r) => SPECIES.find((s) => s.id === r.species)?.rarity !== "LEGENDARY",
    ).length;
    const needed = SPECIES.filter((s) => s.rarity !== "LEGENDARY").length;
    const embed = new EmbedBuilder()
      .setColor(0x00b0ff)
      .setAuthor({
        name: target.displayName,
        iconURL: target.displayAvatarURL(),
      })
      .setTitle(`🐠 AQUARIUM  ${view.rows.length}/${SPECIES.length}`)
      .setDescription(
        `${lines.join("\n")}\n\n${complete >= needed ? "🐋 Legends are biting for you." : `🔒 Catch every non legendary species (${complete}/${needed}) to unlock legends.`}`,
      )
      .addFields(
        {
          name: "💸 Earns",
          value: `${fmt(view.perHour)} 🪙/hour`,
          inline: true,
        },
        {
          name: "📦 Ready to collect",
          value: `${fmt(view.pending)} 🪙`,
          inline: true,
        },
      );
    const mine = target.id === interaction.user.id;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ButtonIdBuilder.collect(interaction.user.id))
        .setLabel(`Collect ${fmt(view.pending)}`)
        .setEmoji("💰")
        .setStyle(ButtonStyle.Success)
        .setDisabled(!mine || view.pending <= 0),
    );
    await interaction.reply({
      embeds: [embed],
      components: mine ? [row] : [],
      allowedMentions: { parse: [] },
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.Collect })
  async collect(interaction: ButtonInteraction) {
    const owner = interaction.customId.slice(
      `${ButtonIdPrefix.Collect}:`.length,
    );
    if (owner !== interaction.user.id) {
      await interaction.reply({
        content: "🐠 Not your aquarium, open yours with /aquarium.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    const result = await CoinService.collect(owner);
    await interaction.update({ components: [] });
    await interaction.followUp({
      embeds: [coinEmbed(interaction.user, result)],
      flags: result.ok ? [] : [MessageFlags.Ephemeral],
    });
  }

  @Slash({
    name: "quest",
    description: "Today's quest, the weekly bounty and live events",
    dmPermission: false,
  })
  async quest(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const acc = await CoinService.get(interaction.user.id);
    const bounty = weeklyBounty();
    const tomorrow = new Date();
    tomorrow.setUTCHours(24, 0, 0, 0);
    const embed = new EmbedBuilder()
      .setColor(0xffd600)
      .setAuthor({
        name: interaction.user.displayName,
        iconURL: interaction.user.displayAvatarURL(),
      })
      .setTitle("📜 QUEST BOARD")
      .addFields(
        {
          name: "📜 Daily quest",
          value: `${CoinService.questLabel(acc)}\nNew quest <t:${Math.floor(tomorrow.getTime() / 1000)}:R>`,
        },
        {
          name: "🎯 Weekly bounty",
          value: `Land a **${bounty.species.emoji} ${bounty.species.name}** of **${bounty.minKg} kg** or more for **${fmt(BOUNTY_REWARD)}** 🪙${acc.bountyWeek === isoWeek() ? " (claimed this week)" : ""}`,
        },
        {
          name: "⚡ Events",
          value: weekendRush()
            ? `**WEEKEND RUSH** is live, ${RUSH_MULTIPLIER}x coins from fishing, dailies and chat drops.`
            : `Weekend Rush (${RUSH_MULTIPLIER}x coins) runs every Saturday and Sunday. Chat drops spawn when the server gets lively.`,
        },
      );
    await interaction.reply({
      embeds: [embed],
      flags: [MessageFlags.Ephemeral],
    });
  }

  @Slash({
    name: "coinflip",
    description: "Bet coins on heads or tails",
    dmPermission: false,
  })
  async coinflip(
    @SlashChoice(
      { name: "heads", value: "heads" },
      { name: "tails", value: "tails" },
    )
    @SlashOption({
      name: "side",
      description: "Heads or tails",
      required: true,
      type: ApplicationCommandOptionType.String,
    })
    side: "heads" | "tails",
    @SlashOption({
      name: "bet",
      description: "Coins to bet",
      required: true,
      minValue: 1,
      type: ApplicationCommandOptionType.Integer,
    })
    bet: number,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const result = await CoinService.coinflip(interaction.user.id, bet, side);
    if (!result.ok) {
      await answer(interaction, result);
      return;
    }
    await interaction.reply({
      embeds: [spinEmbed(interaction.user, side, bet, SPIN_FRAMES[0]!)],
    });
    await spin(interaction, side, bet, result);
  }

  @ButtonComponent({ id: ButtonIdPattern.Coinflip })
  async flipAgain(interaction: ButtonInteraction) {
    const [owner, rawSide, rawBet] = interaction.customId
      .slice(`${ButtonIdPrefix.Coinflip}:`.length)
      .split(":");
    const side = rawSide === "tails" ? "tails" : "heads";
    const bet = Number(rawBet);
    if (owner !== interaction.user.id) {
      await interaction.reply({
        content: "🪙 Get your own coin, use /coinflip.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    const result = await CoinService.coinflip(interaction.user.id, bet, side);
    if (!result.ok) {
      await answer(interaction, result);
      return;
    }
    await interaction.update({
      embeds: [spinEmbed(interaction.user, side, bet, SPIN_FRAMES[0]!)],
      components: [],
    });
    await spin(interaction, side, bet, result);
  }

  @Slash({
    name: "deposit",
    description: "Move coins into your bank, safe from heists",
    dmPermission: false,
  })
  async deposit(
    @SlashOption({
      name: "amount",
      description: "A number of coins, or all",
      required: true,
      type: ApplicationCommandOptionType.String,
    })
    raw: string,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const amount = parseAmount(raw);
    await answer(
      interaction,
      amount === null
        ? BAD_AMOUNT
        : await CoinService.move(interaction.user.id, amount, true),
    );
  }

  @Slash({
    name: "withdraw",
    description: "Move coins from your bank to your wallet",
    dmPermission: false,
  })
  async withdraw(
    @SlashOption({
      name: "amount",
      description: "A number of coins, or all",
      required: true,
      type: ApplicationCommandOptionType.String,
    })
    raw: string,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const amount = parseAmount(raw);
    await answer(
      interaction,
      amount === null
        ? BAD_AMOUNT
        : await CoinService.move(interaction.user.id, amount, false),
    );
  }

  @Slash({
    name: "pay",
    description: "Send coins to up to 5 members, each gets the amount",
    dmPermission: false,
  })
  async pay(
    @SlashOption({
      name: "user",
      description: "Who gets the coins",
      required: true,
      type: ApplicationCommandOptionType.User,
    })
    picked: User | GuildMember,
    @SlashOption({
      name: "amount",
      description: "Coins each person gets",
      required: true,
      minValue: 1,
      type: ApplicationCommandOptionType.Integer,
    })
    amount: number,
    @SlashOption({
      name: "user2",
      description: "Also send the same amount to this member",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked2: User | GuildMember | undefined,
    @SlashOption({
      name: "user3",
      description: "Also send the same amount to this member",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked3: User | GuildMember | undefined,
    @SlashOption({
      name: "user4",
      description: "Also send the same amount to this member",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked4: User | GuildMember | undefined,
    @SlashOption({
      name: "user5",
      description: "Also send the same amount to this member",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    picked5: User | GuildMember | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const users = [picked, picked2, picked3, picked4, picked5]
      .filter((p): p is User | GuildMember => Boolean(p))
      .map(asUser);
    if (users.some((u) => u.bot || u.id === interaction.user.id)) {
      await answer(interaction, {
        ok: false,
        tone: "info",
        title: "🙃 Nice try",
        text: "You can't pay yourself or a bot.",
      });
      return;
    }
    const ids = [...new Set(users.map((u) => u.id))];
    await answer(
      interaction,
      await CoinService.pay(interaction.user.id, ids, amount),
      ids,
    );
  }

  @Slash({
    name: "weekly",
    description: "Claim your weekly coins",
    dmPermission: false,
  })
  async weekly(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await CoinService.weekly(interaction.user.id));
  }

  @Slash({
    name: "sellfish",
    description:
      "Sell repeat catches, one of each species stays in your aquarium",
    dmPermission: false,
  })
  async sellfish(
    @SlashChoice(
      ...["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"].map((r) => ({
        name: r.toLowerCase(),
        value: r,
      })),
    )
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
      await CoinService.sellFish(interaction.user.id, pick),
    );
  }

  @Slash({
    name: "rich",
    description: "Richest coin holders",
    dmPermission: false,
  })
  async rich(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const rows = await CoinService.top(10);
    const lines = rows.map(
      (r, i) =>
        `${MEDALS[i] ?? `**${i + 1}.**`} <@${r.memberId}>  🪙 ${fmt(r.total)}`,
    );
    const embed = new EmbedBuilder()
      .setColor(0xffd600)
      .setTitle("👑 Richest coin holders")
      .setDescription(
        lines.length ? lines.join("\n") : "Nobody has coins yet. Try /daily.",
      );
    await interaction.reply({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
  }
}
