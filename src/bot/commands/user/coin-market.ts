import {
  FOUND_PRICE,
  StockService,
  allCompanies,
  formatPrice,
} from "@/core/services/coins/stock.service";
import { fmt } from "@/core/services/coins/coin.service";
import { answer, inGamesChannel } from "@/core/utils/coins.utils";
import { logger } from "@/lib/logger";
import {
  ApplicationCommandOptionType,
  AutocompleteInteraction,
  CommandInteraction,
  EmbedBuilder,
  MessageFlags,
  type Client,
} from "discord.js";
import {
  Discord,
  Once,
  Slash,
  SlashChoice,
  SlashOption,
  type ArgsOf,
} from "discordx";

async function suggestStocks(interaction: AutocompleteInteraction) {
  const typed = interaction.options.getFocused().toUpperCase();
  const companies = await allCompanies();
  await interaction.respond(
    companies
      .filter(
        (c) =>
          !typed ||
          c.symbol.includes(typed) ||
          c.name.toUpperCase().includes(typed),
      )
      .slice(0, 25)
      .map((c) => ({ name: `${c.symbol} ${c.name}`, value: c.symbol })),
  );
}

function parseAmount(raw: string): number | "all" | null {
  if (raw.trim().toLowerCase() === "all") return "all";
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

@Discord()
export class CoinMarketCommand {
  @Once({ event: "ready" })
  startMarket([client]: ArgsOf<"ready">) {
    const tick = (c: Client) =>
      void StockService.tick(c).catch((e) =>
        logger.error("Market tick failed", { error: String(e) }),
      );
    tick(client);
    setInterval(() => tick(client), 60_000);
  }

  @Slash({
    name: "stocks",
    description: "The coin stock market board",
    dmPermission: false,
  })
  async stocks(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const board = await StockService.board();
    const lines = board.map((b) => {
      const arrow = b.changePct >= 0 ? "📈" : "📉";
      const pct = `${b.changePct >= 0 ? "+" : ""}${b.changePct.toFixed(1)}%`;
      return `${b.company.emoji} **${b.company.symbol}** ${b.company.name}${b.company.ownerId ? ` by <@${b.company.ownerId}>` : ""}\n\`${b.spark || "new"}\` **${formatPrice(b.price)}** 🪙  ${arrow} ${pct} today`;
    });
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x00b0ff)
          .setTitle("📊 COIN STOCK MARKET")
          .setDescription(lines.join("\n\n"))
          .setFooter({
            text: "Prices move every 10 minutes, breaking news can pump or crash a stock. 2% fee per trade.",
          }),
      ],
    });
  }

  @Slash({
    name: "invest",
    description: "Buy or sell shares in the coin stock market",
    dmPermission: false,
  })
  async invest(
    @SlashChoice({ name: "buy", value: "buy" }, { name: "sell", value: "sell" })
    @SlashOption({
      name: "action",
      description: "Buy or sell",
      required: true,
      type: ApplicationCommandOptionType.String,
    })
    action: string,
    @SlashOption({
      name: "stock",
      description: "Which company",
      required: true,
      type: ApplicationCommandOptionType.String,
      autocomplete: suggestStocks,
    })
    symbol: string,
    @SlashOption({
      name: "amount",
      description: "Buy: coins to spend. Sell: shares to sell. Or all.",
      required: true,
      type: ApplicationCommandOptionType.String,
    })
    raw: string,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const amount = parseAmount(raw);
    if (amount === null) {
      await answer(interaction, {
        ok: false,
        tone: "info",
        title: "🤔 How many?",
        text: "Give a whole number, or all.",
      });
      return;
    }
    const id = interaction.user.id;
    await answer(
      interaction,
      action === "sell"
        ? await StockService.sell(id, symbol, amount)
        : await StockService.buy(id, symbol, amount),
    );
  }

  @Slash({
    name: "found",
    description: `Found your own company on the stock market (${FOUND_PRICE.toLocaleString("en-US")} coins)`,
    dmPermission: false,
  })
  async found(
    @SlashOption({
      name: "ticker",
      description: "3 to 5 letters, like NOVA",
      required: true,
      type: ApplicationCommandOptionType.String,
      minLength: 3,
      maxLength: 5,
    })
    ticker: string,
    @SlashOption({
      name: "name",
      description: "Company name",
      required: true,
      type: ApplicationCommandOptionType.String,
      minLength: 3,
      maxLength: 30,
    })
    name: string,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    await answer(
      interaction,
      await StockService.found(interaction.user.id, ticker, name),
    );
  }

  @Slash({
    name: "portfolio",
    description: "Your shares and how they are doing",
    dmPermission: false,
  })
  async portfolio(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const rows = await StockService.portfolio(interaction.user.id);
    const value = rows.reduce((s, r) => s + r.value, 0);
    const profit = rows.reduce((s, r) => s + r.profit, 0);
    const lines = rows.map((r) => {
      const name = r.company
        ? `${r.company.emoji} **${r.company.symbol}**`
        : "?";
      const sign = r.profit >= 0 ? "+" : "";
      return `${name}  ${fmt(r.shares)} shares, bought at ${formatPrice(r.avgCost)}, now ${formatPrice(r.price)}, worth ${fmt(r.value)} 🪙 (${sign}${fmt(r.profit)})`;
    });
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(profit >= 0 ? 0x00e676 : 0xff1744)
          .setAuthor({
            name: interaction.user.displayName,
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setTitle(`💼 PORTFOLIO  ${fmt(value)} 🪙`)
          .setDescription(
            lines.length
              ? lines.join("\n")
              : "No shares yet. Check /stocks and buy with /invest.",
          )
          .addFields({
            name: "Profit or loss",
            value: `${profit >= 0 ? "+" : ""}${fmt(profit)} 🪙`,
            inline: true,
          }),
      ],
      flags: [MessageFlags.Ephemeral],
    });
  }
}
