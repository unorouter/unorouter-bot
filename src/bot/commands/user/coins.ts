import { coinEmbed, flipAgainRow, spinEmbed } from "@/core/embeds/coins.embed";
import {
  CoinService,
  fmt,
  type CoinResult,
} from "@/core/services/coins/coin.service";
import { findTextChannel } from "@/shared/utils/channel.utils";
import { ButtonIdPattern, ButtonIdPrefix } from "@/types/custom-ids";
import {
  ApplicationCommandOptionType,
  ButtonInteraction,
  CommandInteraction,
  EmbedBuilder,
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

const GAMES_CHANNEL = "games";
const SPIN_FRAMES = ["🪙 Flipping.", "🪙 Flipping..", "🪙 Flipping..."];
const MEDALS = ["🥇", "🥈", "🥉"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Keeps the games out of the chat channels. Without a games channel they run anywhere.
async function inGamesChannel(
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

async function answer(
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

@Discord()
export class CoinsCommand {
  @Slash({
    name: "coins",
    description: "Show a coin wallet and bank",
    dmPermission: false,
  })
  async coins(
    @SlashOption({
      name: "user",
      description: "Whose coins (default you)",
      required: false,
      type: ApplicationCommandOptionType.User,
    })
    user: User | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const target = user ?? interaction.user;
    const acc = await CoinService.get(target.id);
    const embed = new EmbedBuilder()
      .setColor(0xd500f9)
      .setAuthor({
        name: target.displayName,
        iconURL: target.displayAvatarURL(),
      })
      .setTitle(`🪙 ${fmt(acc.wallet + acc.bank)} coins`)
      .setThumbnail(target.displayAvatarURL())
      .addFields(
        { name: "👛 Wallet", value: fmt(acc.wallet), inline: true },
        { name: "🏦 Bank", value: fmt(acc.bank), inline: true },
        { name: "🔥 Streak", value: `${acc.streak} days`, inline: true },
      );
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
    description: "Cast a line for coins",
    dmPermission: false,
  })
  async fish(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(interaction, await CoinService.fish(interaction.user.id));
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
    description: "Move coins into your bank, safe from robbers",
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
    name: "rob",
    description: "Try to steal coins from someone's wallet",
    dmPermission: false,
  })
  async rob(
    @SlashOption({
      name: "user",
      description: "Who to rob",
      required: true,
      type: ApplicationCommandOptionType.User,
    })
    user: User,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    if (user.bot || user.id === interaction.user.id) {
      await answer(interaction, {
        ok: false,
        tone: "info",
        title: "🙃 Nice try",
        text: "Pick someone else to rob.",
      });
      return;
    }
    await answer(
      interaction,
      await CoinService.rob(interaction.user.id, user.id),
      [user.id],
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
