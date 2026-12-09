import { CoinDropService } from "@/core/services/coins/coin-drop.service";
import { CoinService, fmt, roll } from "@/core/services/coins/coin.service";
import { asUser, inGamesChannel, sendRefusal } from "@/core/utils/coins.utils";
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
import { ButtonComponent, Discord, Slash, SlashOption } from "discordx";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- Crash ---

const CRASH_TICK_MS = 1_200;
const CRASH_GROWTH = 1.09;
const CRASH_MAX = 50;

// A cash out is judged at the moment Discord stamped the click, and the crash
// waits this long before closing, so a click already in flight still counts.
const CRASH_GRACE_MS = 1_500;

type CrashGame = {
  owner: string;
  bet: number;
  stake: number;
  mult: number;
  crashAt: number;
  startedAt: number;
  crashTime: number;
  over: boolean;
};

function multAt(game: CrashGame, at: number): number {
  const m = CRASH_GROWTH ** ((at - game.startedAt) / CRASH_TICK_MS);
  return Math.floor(Math.min(game.crashAt, Math.max(1, m)) * 100) / 100;
}
const crashes = new Map<number, CrashGame>();
let nextCrashId = 1;

// 1% house edge, so 1 round in 100 crashes at 1.00x. A fair crash point is 1/(1-r).
function crashPoint(): number {
  return Math.min(CRASH_MAX, Math.max(1, 0.99 / (1 - Math.random())));
}

function crashEmbed(
  user: User,
  game: CrashGame,
  state: "flying" | "crashed" | "cashed",
): EmbedBuilder {
  const mult = `${game.mult.toFixed(2)}x`;
  const payout = Math.floor(game.bet * game.mult);
  const rocket = "🟩".repeat(
    Math.min(12, Math.floor(Math.log2(game.mult) * 3) + 1),
  );
  const embed = new EmbedBuilder().setAuthor({
    name: user.displayName,
    iconURL: user.displayAvatarURL(),
  });
  if (state === "flying") {
    return embed
      .setColor(0xff9100)
      .setTitle(`🚀 ${mult}`)
      .setDescription(
        `${rocket}\nCash out now for **${fmt(payout)}** 🪙 before it crashes!`,
      )
      .addFields({ name: "Bet", value: fmt(game.bet), inline: true });
  }
  if (state === "crashed") {
    return embed
      .setColor(0xff1744)
      .setTitle(
        `💥 CRASHED AT ${game.crashAt.toFixed(2)}x  -${fmt(game.bet)} 🪙`,
      )
      .setDescription("The rocket blew up with your coins on board.");
  }
  return embed
    .setColor(game.mult >= 5 ? 0xffd600 : 0x00e676)
    .setTitle(
      `${game.mult >= 5 ? "🎰" : "💰"} CASHED OUT AT ${mult}  +${fmt(payout - game.bet)} 🪙`,
    )
    .setDescription(`It would have crashed at **${game.crashAt.toFixed(2)}x**.`)
    .addFields(
      { name: "Bet", value: fmt(game.bet), inline: true },
      { name: "Payout", value: fmt(payout), inline: true },
    );
}

function cashOutRow(id: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.crash(id))
      .setLabel("Cash out")
      .setEmoji("💰")
      .setStyle(ButtonStyle.Success),
  );
}

// --- Mystery box ---

const BOX_PRICE = 100;
const BOX_TIMEOUT_MS = 60_000;
type BoxGame = {
  owner: string;
  prizes: number[];
  stake: number;
  open: boolean;
};
const boxes = new Map<number, BoxGame>();
let nextBoxId = 1;

function boxRow(
  id: number,
  game: BoxGame,
  picked?: number,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    game.prizes.map((prize, slot) => {
      const b = new ButtonBuilder().setCustomId(ButtonIdBuilder.box(id, slot));
      if (picked === undefined)
        return b
          .setLabel(`Box ${slot + 1}`)
          .setEmoji("🎁")
          .setStyle(ButtonStyle.Primary);
      return b
        .setLabel(fmt(prize))
        .setEmoji(prize >= 500 ? "💎" : prize > BOX_PRICE ? "💰" : "🪨")
        .setStyle(slot === picked ? ButtonStyle.Success : ButtonStyle.Secondary)
        .setDisabled(true);
    }),
  );
}

// --- Heist ---

const HEIST_JOIN_MS = 60_000;
const HEIST_MIN_WALLET = 200;
const HEIST_TARGET_MIN = 500;
const HEIST_COOLDOWN_MS = 60 * 60_000;
const HEIST_PROTECT_MS = 2 * 60 * 60_000;

type Heist = {
  leader: string;
  target: string;
  crew: Set<string>;
  open: boolean;
};
const heists = new Map<number, Heist>();
const heistCooldown = new Map<string, number>();
const heistProtected = new Map<string, number>();
let nextHeistId = 1;

function heistOdds(crew: number): number {
  return Math.min(0.85, 0.25 + 0.15 * crew);
}

function heistEmbed(heist: Heist, endsAt: number): EmbedBuilder {
  const crew = [...heist.crew].map((id) => `<@${id}>`).join(", ");
  return new EmbedBuilder()
    .setColor(0xd500f9)
    .setTitle("🦹 A HEIST IS BEING PLANNED")
    .setDescription(
      `The crew is going after <@${heist.target}>'s wallet. Join with **${HEIST_MIN_WALLET}** 🪙 in your wallet, more robbers means better odds.\n<@${heist.target}>, /deposit fast if you want to keep your coins.\n\nThey strike <t:${Math.floor(endsAt / 1000)}:R>.`,
    )
    .addFields(
      { name: "Crew", value: crew, inline: false },
      {
        name: "Success chance",
        value: `${Math.round(heistOdds(heist.crew.size) * 100)}%`,
        inline: true,
      },
    );
}

function joinRow(id: number): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ButtonIdBuilder.heist(id))
      .setLabel("Join the crew")
      .setEmoji("🦹")
      .setStyle(ButtonStyle.Danger),
  );
}

@Discord()
export class CoinGamesCommand {
  @Slash({
    name: "crash",
    description: "Ride the rocket and cash out before it crashes",
    dmPermission: false,
  })
  async crash(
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
    const stake = await CoinService.debit(interaction.user.id, bet);
    if (!stake) {
      await sendRefusal(
        interaction,
        "Not enough coins",
        `You need **${fmt(bet)}** 🪙 in your wallet.`,
      );
      return;
    }
    const id = nextCrashId++;
    const crashAt = crashPoint();
    const startedAt = Date.now();
    const game: CrashGame = {
      owner: interaction.user.id,
      bet,
      stake,
      mult: 1,
      crashAt,
      startedAt,
      crashTime:
        startedAt +
        (CRASH_TICK_MS * Math.log(crashAt)) / Math.log(CRASH_GROWTH),
      over: false,
    };
    crashes.set(id, game);
    await interaction.reply({
      embeds: [crashEmbed(interaction.user, game, "flying")],
      components: [cashOutRow(id)],
    });

    while (!game.over) {
      await sleep(CRASH_TICK_MS);
      if (game.over) return;
      const now = Date.now();
      if (now >= game.crashTime) {
        await sleep(CRASH_GRACE_MS);
        if (game.over) return;
        game.over = true;
        game.mult = game.crashAt;
        crashes.delete(id);
        await CoinService.settle(game.stake, game.owner, 0);
        await interaction
          .editReply({
            embeds: [crashEmbed(interaction.user, game, "crashed")],
            components: [],
          })
          .catch(() => {});
        return;
      }
      game.mult = multAt(game, now);
      await interaction
        .editReply({ embeds: [crashEmbed(interaction.user, game, "flying")] })
        .catch(() => {});
    }
  }

  @ButtonComponent({ id: ButtonIdPattern.Crash })
  async cashOut(interaction: ButtonInteraction) {
    const id = Number(
      interaction.customId.slice(`${ButtonIdPrefix.Crash}:`.length),
    );
    const game = crashes.get(id);
    if (!game || game.over || interaction.createdTimestamp >= game.crashTime) {
      await interaction.reply({
        content: "💥 Too late, that rocket is gone.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    if (game.owner !== interaction.user.id) {
      await interaction.reply({
        content: "🚀 Not your rocket, start one with /crash.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    // Ended before any await, so the tick loop can't crash a cashed out game.
    game.over = true;
    crashes.delete(id);
    game.mult = multAt(game, interaction.createdTimestamp);
    const quest = await CoinService.settle(
      game.stake,
      game.owner,
      Math.floor(game.bet * game.mult),
      game.mult >= 2 ? "crash2x" : undefined,
    );
    const embed = crashEmbed(interaction.user, game, "cashed");
    if (quest)
      embed.setDescription(`${embed.data.description ?? ""}\n${quest}`);
    await interaction.update({ embeds: [embed], components: [] });
  }

  @Slash({
    name: "box",
    description: `Pay ${BOX_PRICE} coins and pick one of three mystery boxes`,
    dmPermission: false,
  })
  async box(interaction: CommandInteraction) {
    if (!(await inGamesChannel(interaction))) return;
    const stake = await CoinService.debit(interaction.user.id, BOX_PRICE);
    if (!stake) {
      await sendRefusal(
        interaction,
        "Not enough coins",
        `A mystery box costs **${BOX_PRICE}** 🪙.`,
      );
      return;
    }
    const big = Math.random() < 0.05 ? 1_000 : 250;
    const prizes = [big, roll(20, 40), 0].sort(() => Math.random() - 0.5);
    const id = nextBoxId++;
    const game: BoxGame = {
      owner: interaction.user.id,
      prizes,
      stake,
      open: true,
    };
    boxes.set(id, game);
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(0x00e5ff)
          .setAuthor({
            name: interaction.user.displayName,
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setTitle("🎁 PICK A BOX")
          .setDescription(
            `One hides **${fmt(big)}** 🪙, the others hold scraps. Choose wisely.`,
          ),
      ],
      components: [boxRow(id, game)],
    });
    setTimeout(() => {
      if (!game.open) return;
      game.open = false;
      boxes.delete(id);
      void CoinService.settle(game.stake, game.owner, BOX_PRICE);
      void interaction
        .editReply({
          content: "⌛ You took too long, your coins were refunded.",
          components: [],
        })
        .catch(() => {});
    }, BOX_TIMEOUT_MS);
  }

  @ButtonComponent({ id: ButtonIdPattern.Box })
  async pickBox(interaction: ButtonInteraction) {
    const [rawId, rawSlot] = interaction.customId
      .slice(`${ButtonIdPrefix.Box}:`.length)
      .split(":");
    const id = Number(rawId);
    const slot = Number(rawSlot);
    const game = boxes.get(id);
    if (!game || !game.open) {
      await interaction.reply({
        content: "That box is already open.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    if (game.owner !== interaction.user.id) {
      await interaction.reply({
        content: "🎁 Not your box, buy one with /box.",
        flags: [MessageFlags.Ephemeral],
      });
      return;
    }
    game.open = false;
    boxes.delete(id);
    const prize = game.prizes[slot] ?? 0;
    const quest = await CoinService.settle(
      game.stake,
      game.owner,
      prize,
      "box",
    );
    const best = Math.max(...game.prizes);
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setColor(
            prize === best ? (best >= 1000 ? 0xffd600 : 0x00e676) : 0xff1744,
          )
          .setAuthor({
            name: interaction.user.displayName,
            iconURL: interaction.user.displayAvatarURL(),
          })
          .setTitle(
            prize === best
              ? `${best >= 1000 ? "💎 JACKPOT" : "💰 BIG PRIZE"}  +${fmt(prize)} 🪙`
              : `🪨 SCRAPS  +${fmt(prize)} 🪙`,
          )
          .setDescription(
            `${prize === best ? "You found the good one!" : `The big prize was in box ${game.prizes.indexOf(best) + 1}.`}${quest ? `\n${quest}` : ""}`,
          ),
      ],
      components: [boxRow(id, game, slot)],
    });
  }

  @Slash({
    name: "heist",
    description: "Plan a heist on someone's wallet, others can join your crew",
    dmPermission: false,
  })
  async heist(
    @SlashOption({
      name: "target",
      description: "Whose wallet to hit",
      required: true,
      type: ApplicationCommandOptionType.User,
    })
    picked: User | GuildMember,
    interaction: CommandInteraction,
  ) {
    if (!(await inGamesChannel(interaction))) return;
    const target = asUser(picked);
    const leader = interaction.user.id;
    const now = Date.now();
    if (target.bot || target.id === leader) {
      await sendRefusal(
        interaction,
        "🙃 Nice try",
        "Pick someone else to rob.",
      );
      return;
    }
    const cooldown = heistCooldown.get(leader) ?? 0;
    if (cooldown > now) {
      await sendRefusal(
        interaction,
        "⏳ Lie low for a bit",
        `You can plan another heist <t:${Math.floor(cooldown / 1000)}:R>.`,
      );
      return;
    }
    const safe = heistProtected.get(target.id) ?? 0;
    if (safe > now) {
      await sendRefusal(
        interaction,
        "🚔 Too hot",
        `<@${target.id}> was just hit, the cops are watching them until <t:${Math.floor(safe / 1000)}:R>.`,
      );
      return;
    }
    if ((await CoinService.wallet(leader)) < HEIST_MIN_WALLET) {
      await sendRefusal(
        interaction,
        "Too broke to plan a heist",
        `You need **${HEIST_MIN_WALLET}** 🪙 in your wallet.`,
      );
      return;
    }
    if ((await CoinService.wallet(target.id)) < HEIST_TARGET_MIN) {
      await sendRefusal(
        interaction,
        "Not worth it",
        `<@${target.id}> has less than **${HEIST_TARGET_MIN}** 🪙 on them.`,
      );
      return;
    }

    heistCooldown.set(leader, now + HEIST_COOLDOWN_MS);
    const id = nextHeistId++;
    const heist: Heist = {
      leader,
      target: target.id,
      crew: new Set([leader]),
      open: true,
    };
    heists.set(id, heist);
    const endsAt = now + HEIST_JOIN_MS;
    await interaction.reply({
      content: `<@${target.id}>`,
      embeds: [heistEmbed(heist, endsAt)],
      components: [joinRow(id)],
      allowedMentions: { users: [target.id] },
    });

    await sleep(HEIST_JOIN_MS);
    heist.open = false;
    heists.delete(id);
    const crew: string[] = [];
    for (const m of heist.crew)
      if ((await CoinService.wallet(m)) >= HEIST_MIN_WALLET) crew.push(m);
    if (!crew.length) {
      await interaction
        .editReply({
          content: "",
          embeds: [
            new EmbedBuilder()
              .setColor(0x546e7a)
              .setTitle("🦹 HEIST CALLED OFF")
              .setDescription("The crew spent their coins before the job."),
          ],
          components: [],
        })
        .catch(() => {});
      return;
    }
    const success = Math.random() < heistOdds(crew.length);
    const result = await CoinService.settleHeist(crew, target.id, success);
    heistProtected.set(target.id, Date.now() + HEIST_PROTECT_MS);
    const names = crew.map((m) => `<@${m}>`).join(", ");
    const embed = success
      ? new EmbedBuilder()
          .setColor(result.total > 0 ? 0x00e676 : 0x546e7a)
          .setTitle(
            result.total > 0
              ? `💰 HEIST SUCCESS  +${fmt(result.total)} 🪙`
              : "🦹 EMPTY VAULT",
          )
          .setDescription(
            result.total > 0
              ? `${names} got away with **${fmt(result.total)}** 🪙 from <@${target.id}>, **${fmt(result.each)}** each.`
              : `<@${target.id}> banked everything in time. Nothing to take.`,
          )
      : new EmbedBuilder()
          .setColor(0xff1744)
          .setTitle(`🚨 BUSTED  -${fmt(result.total)} 🪙`)
          .setDescription(
            `The crew got caught. ${names} paid <@${target.id}> up to **${fmt(result.each)}** 🪙 each to walk away.`,
          );
    await interaction
      .editReply({
        content: "",
        embeds: [embed],
        components: [],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  @ButtonComponent({ id: ButtonIdPattern.Heist })
  async joinHeist(interaction: ButtonInteraction) {
    const id = Number(
      interaction.customId.slice(`${ButtonIdPrefix.Heist}:`.length),
    );
    const heist = heists.get(id);
    const me = interaction.user.id;
    const reply = (content: string) =>
      interaction.reply({ content, flags: [MessageFlags.Ephemeral] });
    if (!heist || !heist.open)
      return void (await reply("This heist already went down."));
    if (me === heist.target)
      return void (await reply(
        "You can't rob yourself. Try /deposit instead.",
      ));
    if (heist.crew.has(me))
      return void (await reply("You're already in the crew."));
    if ((await CoinService.wallet(me)) < HEIST_MIN_WALLET)
      return void (await reply(
        `You need **${HEIST_MIN_WALLET}** 🪙 in your wallet to join.`,
      ));
    heist.crew.add(me);
    const endsAt =
      Number(
        interaction.message.embeds[0]?.description?.match(/<t:(\d+):R>/)?.[1] ??
          0,
      ) * 1000;
    await interaction.update({
      embeds: [heistEmbed(heist, endsAt)],
      allowedMentions: { parse: [] },
    });
  }

  @ButtonComponent({ id: ButtonIdPattern.Drop })
  async grabDrop(interaction: ButtonInteraction) {
    await CoinDropService.grab(
      interaction,
      Number(interaction.customId.slice(`${ButtonIdPrefix.Drop}:`.length)),
    );
  }
}
