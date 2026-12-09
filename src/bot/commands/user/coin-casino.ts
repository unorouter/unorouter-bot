import { CoinService, fmt, roll } from "@/core/services/coins/coin.service";
import {
  LotteryService,
  TICKET_PRICE,
} from "@/core/services/coins/lottery.service";
import { answer, inGamesChannel, sendRefusal } from "@/core/utils/coins.utils";
import { logger } from "@/lib/logger";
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
  MessageFlags,
  type Client,
  type User,
} from "discord.js";
import {
  ButtonComponent,
  Discord,
  Once,
  Slash,
  SlashOption,
  type ArgsOf,
} from "discordx";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const GAME_TIMEOUT_MS = 2 * 60_000;
const EDGE = 0.97;

const COLOR = {
  win: 0x00e676,
  lose: 0xff1744,
  jackpot: 0xffd600,
  play: 0xff9100,
  info: 0xd500f9,
};

function base(user: User, color: number): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(color)
    .setAuthor({ name: user.displayName, iconURL: user.displayAvatarURL() });
}

async function notYours(interaction: ButtonInteraction, what: string) {
  await interaction.reply({
    content: `Not your ${what}, start your own.`,
    flags: [MessageFlags.Ephemeral],
  });
}

function betOption(description = "Coins to bet") {
  return {
    name: "bet",
    description,
    required: true,
    minValue: 1,
    type: ApplicationCommandOptionType.Integer,
  } satisfies Parameters<typeof SlashOption>[0];
}

// --- Slots ---

const REEL = [
  { s: "🍒", w: 30, pay: 5 },
  { s: "🍋", w: 25, pay: 8 },
  { s: "🔔", w: 20, pay: 12 },
  { s: "⭐", w: 12, pay: 30 },
  { s: "💎", w: 8, pay: 80 },
  { s: "7️⃣", w: 5, pay: 250 },
];
const REEL_TOTAL = REEL.reduce((s, r) => s + r.w, 0);

function spinReel(): (typeof REEL)[number] {
  let pick = Math.random() * REEL_TOTAL;
  return REEL.find((r) => (pick -= r.w) < 0) ?? REEL[0]!;
}

// --- Blackjack ---

type Card = { rank: string; value: number };
const RANKS = [
  "A",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "10",
  "J",
  "Q",
  "K",
];
const SUITS = ["♠", "♥", "♦", "♣"];

function draw(): Card & { suit: string } {
  const i = Math.floor(Math.random() * 13);
  const rank = RANKS[i]!;
  return {
    rank,
    suit: SUITS[Math.floor(Math.random() * 4)]!,
    value: i === 0 ? 11 : Math.min(10, i + 1),
  };
}

function handValue(hand: Card[]): number {
  let total = hand.reduce((s, c) => s + c.value, 0);
  let aces = hand.filter((c) => c.rank === "A").length;
  while (total > 21 && aces-- > 0) total -= 10;
  return total;
}

type BjGame = {
  owner: string;
  bet: number;
  stake: number;
  player: Array<Card & { suit: string }>;
  dealer: Array<Card & { suit: string }>;
  over: boolean;
};
const bjGames = new Map<number, BjGame>();
let nextBj = 1;

function showHand(hand: Array<Card & { suit: string }>, hideSecond = false) {
  return hand
    .map((c, i) => (hideSecond && i === 1 ? "`??`" : `\`${c.rank}${c.suit}\``))
    .join(" ");
}

function bjEmbed(
  user: User,
  g: BjGame,
  result?: { title: string; color: number },
) {
  return base(user, result?.color ?? COLOR.play)
    .setTitle(result?.title ?? `🃏 BLACKJACK  ${fmt(g.bet)} 🪙`)
    .addFields(
      {
        name: `Dealer ${result ? handValue(g.dealer) : "?"}`,
        value: showHand(g.dealer, !result),
      },
      { name: `You ${handValue(g.player)}`, value: showHand(g.player) },
    );
}

function bjRow(id: number, canDouble: boolean) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.blackjack(id, "hit"))
      .setLabel("Hit")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.blackjack(id, "stand"))
      .setLabel("Stand")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.blackjack(id, "double"))
      .setLabel("Double")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!canDouble),
  );
}

// Dealer draws to 17, then the hand is paid. Returns the finished embed.
async function settleBj(user: User, g: BjGame): Promise<EmbedBuilder> {
  g.over = true;
  const player = handValue(g.player);
  if (player <= 21) while (handValue(g.dealer) < 17) g.dealer.push(draw());
  const dealer = handValue(g.dealer);
  const natural = player === 21 && g.player.length === 2;
  let payout = 0;
  let title: string;
  let color = COLOR.lose;
  if (player > 21) {
    title = `💥 BUST  -${fmt(g.bet)} 🪙`;
  } else if (natural && !(dealer === 21 && g.dealer.length === 2)) {
    payout = Math.floor(g.bet * 2.5);
    title = `🎰 BLACKJACK  +${fmt(payout - g.bet)} 🪙`;
    color = COLOR.jackpot;
  } else if (dealer > 21 || player > dealer) {
    payout = g.bet * 2;
    title = `💰 YOU WIN  +${fmt(g.bet)} 🪙`;
    color = COLOR.win;
  } else if (player === dealer) {
    payout = g.bet;
    title = "🤝 PUSH, bet returned";
    color = COLOR.info;
  } else {
    title = `💸 DEALER WINS  -${fmt(g.bet)} 🪙`;
  }
  await CoinService.settle(g.stake, g.owner, payout);
  return bjEmbed(user, g, { title, color });
}

// --- Mines ---

const MINE_CELLS = 20;
type MinesGame = {
  owner: string;
  bet: number;
  stake: number;
  mines: Set<number>;
  revealed: Set<number>;
  over: boolean;
};
const minesGames = new Map<number, MinesGame>();
let nextMines = 1;

function minesMultiplier(mines: number, picks: number): number {
  let m = 1;
  for (let i = 0; i < picks; i++)
    m *= (MINE_CELLS - i) / (MINE_CELLS - mines - i);
  return picks ? m * EDGE : 1;
}

function minesRows(id: number, g: MinesGame, reveal = false) {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let r = 0; r < 4; r++) {
    const row = new ActionRowBuilder<ButtonBuilder>();
    for (let c = 0; c < 5; c++) {
      const cell = r * 5 + c;
      const open = g.revealed.has(cell);
      const mine = g.mines.has(cell);
      const b = new ButtonBuilder().setCustomId(
        ButtonIdBuilder.mines(id, cell),
      );
      if (open)
        b.setEmoji("💎").setStyle(ButtonStyle.Success).setDisabled(true);
      else if (reveal && mine)
        b.setEmoji("💣").setStyle(ButtonStyle.Danger).setDisabled(true);
      else b.setEmoji("🟦").setStyle(ButtonStyle.Secondary).setDisabled(g.over);
      row.addComponents(b);
    }
    rows.push(row);
  }
  const mult = minesMultiplier(g.mines.size, g.revealed.size);
  rows.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(ButtonIdBuilder.mines(id, "cash"))
        .setLabel(`Cash out ${fmt(Math.floor(g.bet * mult))}`)
        .setEmoji("💰")
        .setStyle(ButtonStyle.Success)
        .setDisabled(g.over || g.revealed.size === 0),
    ),
  );
  return rows;
}

function minesEmbed(user: User, g: MinesGame, title?: string, color?: number) {
  const mult = minesMultiplier(g.mines.size, g.revealed.size);
  const next = minesMultiplier(g.mines.size, g.revealed.size + 1);
  return base(user, color ?? COLOR.play)
    .setTitle(title ?? `💣 MINES  ${g.mines.size} hidden`)
    .setDescription(
      title
        ? null
        : `Find gems, dodge bombs. Now **${mult.toFixed(2)}x**, next gem **${next.toFixed(2)}x**.`,
    )
    .addFields({ name: "Bet", value: fmt(g.bet), inline: true });
}

// --- Higher or lower ---

type HlGame = {
  owner: string;
  bet: number;
  stake: number;
  card: number;
  mult: number;
  streak: number;
  over: boolean;
};
const hlGames = new Map<number, HlGame>();
let nextHl = 1;
const cardName = (v: number) => RANKS[v - 1]!;

function hlOdds(card: number) {
  return {
    hi: card < 13 ? (EDGE * 12) / (13 - card) : 0,
    lo: card > 1 ? (EDGE * 12) / (card - 1) : 0,
  };
}

function hlView(
  id: number,
  user: User,
  g: HlGame,
  title?: string,
  color?: number,
) {
  const odds = hlOdds(g.card);
  const embed = base(user, color ?? COLOR.play)
    .setTitle(title ?? `🔼🔽 HIGHER OR LOWER  ${g.mult.toFixed(2)}x`)
    .setDescription(`Card **${cardName(g.card)}**  streak ${g.streak}`)
    .addFields({ name: "Bet", value: fmt(g.bet), inline: true });
  if (g.over) return { embeds: [embed], components: [] };
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.highLow(id, "hi"))
      .setLabel(`Higher ${odds.hi ? `${odds.hi.toFixed(2)}x` : ""}`.trim())
      .setEmoji("🔼")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!odds.hi),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.highLow(id, "lo"))
      .setLabel(`Lower ${odds.lo ? `${odds.lo.toFixed(2)}x` : ""}`.trim())
      .setEmoji("🔽")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!odds.lo),
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.highLow(id, "cash"))
      .setLabel(`Cash out ${fmt(Math.floor(g.bet * g.mult))}`)
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success)
      .setDisabled(g.streak === 0),
  );
  return { embeds: [embed], components: [row] };
}

let lastDrawCheck = "";

@Discord()
export class CoinCasinoCommand {
  @Once({ event: "ready" })
  startLottery([client]: ArgsOf<"ready">) {
    void CoinService.refundOpenStakes()
      .then(
        (n) =>
          n && logger.info("Refunded stakes of games cut by restart", { n }),
      )
      .catch((e) => logger.error("Stake refund failed", { error: String(e) }));
    const tick = (c: Client) => {
      const day = new Date().toISOString().slice(0, 10);
      if (lastDrawCheck === day) return;
      lastDrawCheck = day;
      void LotteryService.drawDue(c).catch((e) =>
        logger.error("Lottery draw failed", { error: String(e) }),
      );
    };
    tick(client);
    setInterval(() => tick(client), 60_000);
  }

  @Slash({
    name: "slots",
    description: "Spin the slot machine",
    dmPermission: false,
  })
  async slots(
    @SlashOption(betOption()) bet: number,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const stake = await CoinService.debit(interaction.user.id, bet);
    if (!stake) {
      await sendRefusal(
        interaction,
        "Not enough coins",
        `You need **${fmt(bet)}** 🪙 in your wallet.`,
      );
      return;
    }
    const a = spinReel();
    const b = spinReel();
    const c = spinReel();
    const reels = [a, b, c];
    const frame = (shown: number) =>
      reels.map((r, i) => (i < shown ? r.s : "❔")).join(" ┃ ");
    await interaction.reply({
      embeds: [
        base(interaction.user, COLOR.play)
          .setTitle("🎰 SPINNING")
          .setDescription(`## ${frame(0)}`),
      ],
    });
    for (let i = 1; i <= 2; i++) {
      await sleep(700);
      await interaction.editReply({
        embeds: [
          base(interaction.user, COLOR.play)
            .setTitle("🎰 SPINNING")
            .setDescription(`## ${frame(i)}`),
        ],
      });
    }
    await sleep(700);
    let payout = 0;
    if (a.s === b.s && b.s === c.s) payout = bet * a.pay;
    else if (a.s === b.s || b.s === c.s || a.s === c.s) payout = bet;
    await CoinService.settle(stake, interaction.user.id, payout);
    const title =
      payout > bet
        ? `${payout >= bet * 30 ? "🎰 JACKPOT" : "💰 THREE IN A ROW"}  +${fmt(payout - bet)} 🪙`
        : payout === bet
          ? "🤝 PAIR, bet returned"
          : `💸 NO LUCK  -${fmt(bet)} 🪙`;
    await interaction.editReply({
      embeds: [
        base(
          interaction.user,
          payout > bet
            ? payout >= bet * 30
              ? COLOR.jackpot
              : COLOR.win
            : payout
              ? COLOR.info
              : COLOR.lose,
        )
          .setTitle(title)
          .setDescription(`## ${frame(3)}`)
          .setFooter({
            text: "3 of a kind pays 5x to 250x, any pair returns your bet",
          }),
      ],
    });
  }

  @Slash({
    name: "blackjack",
    description: "Beat the dealer to 21",
    dmPermission: false,
  })
  async blackjack(
    @SlashOption(betOption()) bet: number,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const stake = await CoinService.debit(interaction.user.id, bet);
    if (!stake) {
      await sendRefusal(
        interaction,
        "Not enough coins",
        `You need **${fmt(bet)}** 🪙 in your wallet.`,
      );
      return;
    }
    const id = nextBj++;
    const g: BjGame = {
      owner: interaction.user.id,
      bet,
      stake,
      player: [draw(), draw()],
      dealer: [draw(), draw()],
      over: false,
    };
    bjGames.set(id, g);
    if (handValue(g.player) === 21) {
      bjGames.delete(id);
      await interaction.reply({
        embeds: [await settleBj(interaction.user, g)],
      });
      return;
    }
    await interaction.reply({
      embeds: [bjEmbed(interaction.user, g)],
      components: [bjRow(id, true)],
    });
    setTimeout(() => {
      if (g.over) return;
      bjGames.delete(id);
      void settleBj(interaction.user, g).then((embed) =>
        interaction
          .editReply({
            embeds: [embed.setFooter({ text: "Timed out, auto stand" })],
            components: [],
          })
          .catch(() => {}),
      );
    }, GAME_TIMEOUT_MS);
  }

  @ButtonComponent({ id: ButtonIdPattern.Blackjack })
  async blackjackMove(interaction: ButtonInteraction) {
    const [rawId, action] = interaction.customId
      .slice(`${ButtonIdPrefix.Blackjack}:`.length)
      .split(":");
    const id = Number(rawId);
    const g = bjGames.get(id);
    if (!g || g.over) {
      await interaction.reply({
        content: "That hand is over.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    if (g.owner !== interaction.user.id)
      return void (await notYours(interaction, "hand"));
    if (action === "double") {
      if (
        g.player.length !== 2 ||
        !(await CoinService.raise(g.stake, g.owner, g.bet))
      ) {
        await interaction.reply({
          content: "You can't double this hand.",
          flags: [MessageFlags.Ephemeral],
        });
        return;
      }
      g.bet *= 2;
      g.player.push(draw());
    } else if (action === "hit") {
      g.player.push(draw());
      if (handValue(g.player) < 21) {
        await interaction.update({
          embeds: [bjEmbed(interaction.user, g)],
          components: [bjRow(id, false)],
        });
        return;
      }
    }
    bjGames.delete(id);
    await interaction.update({
      embeds: [await settleBj(interaction.user, g)],
      components: [],
    });
  }

  @Slash({
    name: "mines",
    description: "Find gems on a grid without hitting a bomb",
    dmPermission: false,
  })
  async mines(
    @SlashOption(betOption()) bet: number,
    @SlashOption({
      name: "bombs",
      description: "How many bombs (1 to 10, more bombs pay more)",
      required: false,
      minValue: 1,
      maxValue: 10,
      type: ApplicationCommandOptionType.Integer,
    })
    bombs: number | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const stake = await CoinService.debit(interaction.user.id, bet);
    if (!stake) {
      await sendRefusal(
        interaction,
        "Not enough coins",
        `You need **${fmt(bet)}** 🪙 in your wallet.`,
      );
      return;
    }
    const count = bombs ?? 3;
    const mines = new Set<number>();
    while (mines.size < count)
      mines.add(Math.floor(Math.random() * MINE_CELLS));
    const id = nextMines++;
    const g: MinesGame = {
      owner: interaction.user.id,
      bet,
      stake,
      mines,
      revealed: new Set(),
      over: false,
    };
    minesGames.set(id, g);
    await interaction.reply({
      embeds: [minesEmbed(interaction.user, g)],
      components: minesRows(id, g),
    });
    setTimeout(() => {
      if (g.over) return;
      g.over = true;
      minesGames.delete(id);
      const payout = Math.floor(
        g.bet * minesMultiplier(g.mines.size, g.revealed.size),
      );
      void CoinService.settle(g.stake, g.owner, payout);
      void interaction
        .editReply({
          embeds: [
            minesEmbed(
              interaction.user,
              g,
              `⌛ AUTO CASHED OUT  ${fmt(payout)} 🪙`,
              COLOR.info,
            ),
          ],
          components: minesRows(id, g, true),
        })
        .catch(() => {});
    }, GAME_TIMEOUT_MS);
  }

  @ButtonComponent({ id: ButtonIdPattern.Mines })
  async minesMove(interaction: ButtonInteraction) {
    const [rawId, cellRaw] = interaction.customId
      .slice(`${ButtonIdPrefix.Mines}:`.length)
      .split(":");
    const id = Number(rawId);
    const g = minesGames.get(id);
    if (!g || g.over) {
      await interaction.reply({
        content: "That board is finished.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    if (g.owner !== interaction.user.id)
      return void (await notYours(interaction, "board"));
    if (cellRaw === "cash") {
      g.over = true;
      minesGames.delete(id);
      const mult = minesMultiplier(g.mines.size, g.revealed.size);
      const payout = Math.floor(g.bet * mult);
      await CoinService.settle(g.stake, g.owner, payout);
      await interaction.update({
        embeds: [
          minesEmbed(
            interaction.user,
            g,
            `💰 CASHED OUT AT ${mult.toFixed(2)}x  +${fmt(payout - g.bet)} 🪙`,
            mult >= 5 ? COLOR.jackpot : COLOR.win,
          ),
        ],
        components: minesRows(id, g, true),
      });
      return;
    }
    const cell = Number(cellRaw);
    if (g.mines.has(cell)) {
      g.over = true;
      minesGames.delete(id);
      await CoinService.settle(g.stake, g.owner, 0);
      await interaction.update({
        embeds: [
          minesEmbed(
            interaction.user,
            g,
            `💥 BOOM, hit 1 of ${g.mines.size} bombs  -${fmt(g.bet)} 🪙`,
            COLOR.lose,
          ),
        ],
        components: minesRows(id, g, true),
      });
      return;
    }
    g.revealed.add(cell);
    if (g.revealed.size === MINE_CELLS - g.mines.size) {
      g.over = true;
      minesGames.delete(id);
      const payout = Math.floor(
        g.bet * minesMultiplier(g.mines.size, g.revealed.size),
      );
      await CoinService.settle(g.stake, g.owner, payout);
      await interaction.update({
        embeds: [
          minesEmbed(
            interaction.user,
            g,
            `💎 CLEARED THE BOARD  +${fmt(payout - g.bet)} 🪙`,
            COLOR.jackpot,
          ),
        ],
        components: minesRows(id, g, true),
      });
      return;
    }
    await interaction.update({
      embeds: [minesEmbed(interaction.user, g)],
      components: minesRows(id, g),
    });
  }

  @Slash({
    name: "highlow",
    description: "Guess if the next card is higher or lower, cash out any time",
    dmPermission: false,
  })
  async highlow(
    @SlashOption(betOption()) bet: number,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const stake = await CoinService.debit(interaction.user.id, bet);
    if (!stake) {
      await sendRefusal(
        interaction,
        "Not enough coins",
        `You need **${fmt(bet)}** 🪙 in your wallet.`,
      );
      return;
    }
    const id = nextHl++;
    const g: HlGame = {
      owner: interaction.user.id,
      bet,
      stake,
      card: roll(2, 12),
      mult: 1,
      streak: 0,
      over: false,
    };
    hlGames.set(id, g);
    await interaction.reply(hlView(id, interaction.user, g));
    setTimeout(() => {
      if (g.over) return;
      g.over = true;
      hlGames.delete(id);
      const payout = Math.floor(g.bet * g.mult);
      void CoinService.settle(g.stake, g.owner, payout);
      void interaction
        .editReply(
          hlView(
            id,
            interaction.user,
            g,
            `⌛ AUTO CASHED OUT  ${fmt(payout)} 🪙`,
            COLOR.info,
          ),
        )
        .catch(() => {});
    }, GAME_TIMEOUT_MS);
  }

  @ButtonComponent({ id: ButtonIdPattern.HighLow })
  async highlowMove(interaction: ButtonInteraction) {
    const [rawId, action] = interaction.customId
      .slice(`${ButtonIdPrefix.HighLow}:`.length)
      .split(":");
    const id = Number(rawId);
    const g = hlGames.get(id);
    if (!g || g.over) {
      await interaction.reply({
        content: "That round is over.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    if (g.owner !== interaction.user.id)
      return void (await notYours(interaction, "round"));
    if (action === "cash") {
      g.over = true;
      hlGames.delete(id);
      const payout = Math.floor(g.bet * g.mult);
      await CoinService.settle(g.stake, g.owner, payout);
      await interaction.update(
        hlView(
          id,
          interaction.user,
          g,
          `💰 CASHED OUT AT ${g.mult.toFixed(2)}x  +${fmt(payout - g.bet)} 🪙`,
          g.mult >= 5 ? COLOR.jackpot : COLOR.win,
        ),
      );
      return;
    }
    const odds = hlOdds(g.card);
    const next = roll(1, 13);
    if (next === g.card) {
      await interaction.update(
        hlView(
          id,
          interaction.user,
          g,
          `🤝 ANOTHER ${cardName(next)}, tie, keep going  ${g.mult.toFixed(2)}x`,
        ),
      );
      return;
    }
    const won = action === "hi" ? next > g.card : next < g.card;
    const prev = g.card;
    g.card = next;
    if (!won) {
      g.over = true;
      hlGames.delete(id);
      await CoinService.settle(g.stake, g.owner, 0);
      await interaction.update(
        hlView(
          id,
          interaction.user,
          g,
          `💸 ${cardName(next)} after ${cardName(prev)}, YOU LOSE  -${fmt(g.bet)} 🪙`,
          COLOR.lose,
        ),
      );
      return;
    }
    g.mult *= action === "hi" ? odds.hi : odds.lo;
    g.streak++;
    await interaction.update(hlView(id, interaction.user, g));
  }

  @Slash({
    name: "lottery",
    description: `Daily lottery, ${TICKET_PRICE} coins a ticket, drawn after midnight UTC`,
    dmPermission: false,
  })
  async lottery(
    @SlashOption({
      name: "tickets",
      description: "How many tickets to buy (leave empty to see the pot)",
      required: false,
      minValue: 1,
      maxValue: 50,
      type: ApplicationCommandOptionType.Integer,
    })
    tickets: number | undefined,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    if (tickets) {
      await answer(
        interaction,
        await LotteryService.buy(interaction.user.id, tickets),
      );
      return;
    }
    const s = await LotteryService.status(interaction.user.id);
    const midnight = new Date();
    midnight.setUTCHours(24, 0, 0, 0);
    await interaction.reply({
      embeds: [
        base(interaction.user, COLOR.jackpot)
          .setTitle(`🎟️ TODAY'S POT  ${fmt(s.pot)} 🪙`)
          .setDescription(
            `Drawn <t:${Math.floor(midnight.getTime() / 1000)}:R>. More tickets, better odds. Buy with /lottery tickets.`,
          )
          .addFields(
            { name: "Your tickets", value: fmt(s.mine), inline: true },
            { name: "All tickets", value: fmt(s.total), inline: true },
            {
              name: "Your odds",
              value: s.total
                ? `${Math.round((s.mine / s.total) * 1000) / 10}%`
                : "0%",
              inline: true,
            },
          ),
      ],
      flags: [MessageFlags.Ephemeral],
    });
  }
}
