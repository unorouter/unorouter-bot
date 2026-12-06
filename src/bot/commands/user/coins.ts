import {
  CoinService,
  type CoinResult,
} from "@/core/services/coins/coin.service";
import { findTextChannel } from "@/shared/utils/channel.utils";
import {
  ApplicationCommandOptionType,
  CommandInteraction,
  MessageFlags,
  User,
} from "discord.js";
import { Discord, Slash, SlashChoice, SlashOption } from "discordx";

const GAMES_CHANNEL = "games";

// Keeps the games out of the chat channels. Without a games channel they run anywhere.
async function inGamesChannel(
  interaction: CommandInteraction,
): Promise<boolean> {
  const games = interaction.guild
    ? findTextChannel(interaction.guild, GAMES_CHANNEL)
    : null;
  if (!games || interaction.channelId === games.id) return true;
  await interaction.reply({
    content: `Coin games are played in <#${games.id}>.`,
    flags: [MessageFlags.Ephemeral],
  });
  return false;
}

async function answer(
  interaction: CommandInteraction,
  result: CoinResult,
  ping: string[] = [],
): Promise<void> {
  await interaction.reply({
    content: result.text,
    allowedMentions: { users: result.ok ? ping : [] },
    flags: result.ok ? [] : [MessageFlags.Ephemeral],
  });
}

function parseAmount(raw: string): number | "all" | null {
  if (raw.trim().toLowerCase() === "all") return "all";
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const AMOUNT_OPTION = {
  name: "amount",
  description: "A number of coins, or all",
  required: true,
  type: ApplicationCommandOptionType.String,
} as const;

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
    await interaction.reply({
      content: `<@${target.id}> has **${acc.wallet}** coins in the wallet and **${acc.bank}** in the bank. Daily streak ${acc.streak}.`,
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
    await answer(
      interaction,
      await CoinService.coinflip(interaction.user.id, bet, side),
    );
  }

  @Slash({
    name: "deposit",
    description: "Move coins into your bank, safe from robbers",
    dmPermission: false,
  })
  async deposit(
    @SlashOption(AMOUNT_OPTION) raw: string,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const amount = parseAmount(raw);
    if (amount === null) {
      await answer(interaction, {
        ok: false,
        text: "Give a whole number of coins, or all.",
      });
      return;
    }
    await answer(
      interaction,
      await CoinService.move(interaction.user.id, amount, true),
    );
  }

  @Slash({
    name: "withdraw",
    description: "Move coins from your bank to your wallet",
    dmPermission: false,
  })
  async withdraw(
    @SlashOption(AMOUNT_OPTION) raw: string,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const amount = parseAmount(raw);
    if (amount === null) {
      await answer(interaction, {
        ok: false,
        text: "Give a whole number of coins, or all.",
      });
      return;
    }
    await answer(
      interaction,
      await CoinService.move(interaction.user.id, amount, false),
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
    const lines = rows.map((r, i) => `${i + 1}. <@${r.memberId}> ${r.total}`);
    await interaction.reply({
      content: lines.length
        ? `**Richest coin holders**\n${lines.join("\n")}`
        : "Nobody has coins yet. Try /daily.",
      allowedMentions: { parse: [] },
    });
  }
}
