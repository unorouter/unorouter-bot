import { db } from "@/lib/db";
import { coinAccount } from "@/lib/db-schema";
import { RUSH_MULTIPLIER, weekendRush } from "@/core/services/coins/coin.data";
import {
  addWallet,
  fmt,
  one,
  readyAt,
  refused,
  roll,
  type Account,
  type CoinResult,
} from "@/core/services/coins/coin.service";
import { eq } from "drizzle-orm";

const MIN = 60_000;
export const EARN_COOLDOWN = {
  dig: 5 * MIN,
  work: 60 * MIN,
  beg: 2 * MIN,
  search: 3 * MIN,
} as const;

type Outcome = { weight: number; min: number; max: number; lines: string[] };

function pick<T extends { weight: number }>(table: T[]): T {
  const total = table.reduce((s, t) => s + t.weight, 0);
  let r = Math.random() * total;
  return table.find((t) => (r -= t.weight) < 0) ?? table[0]!;
}

function line(lines: string[]): string {
  return lines[Math.floor(Math.random() * lines.length)]!;
}

const rush = () => (weekendRush() ? RUSH_MULTIPLIER : 1);
const rushNote = () =>
  weekendRush() ? `\n⚡ **WEEKEND RUSH** ${RUSH_MULTIPLIER}x coins` : "";

const DIG: Outcome[] = [
  {
    weight: 70,
    min: 5,
    max: 40,
    lines: [
      "a rusty bottle cap",
      "some old coins",
      "a lost earbud",
      "a pile of bottle caps",
      "a fossilized sandwich",
    ],
  },
  {
    weight: 25,
    min: 200,
    max: 800,
    lines: [
      "a buried treasure chest",
      "a pirate's coin pouch",
      "a box of vintage GPUs",
    ],
  },
  {
    weight: 5,
    min: 2_000,
    max: 2_000,
    lines: ["an ancient golden relic", "a lost crown"],
  },
];

const JOBS = [
  "fixed a melted GPU cluster",
  "labeled 3,000 training images",
  "rewrote a prompt for a picky client",
  "babysat a rate limited server",
  "debugged a chatbot that thought it was a pirate",
  "delivered pizza to the data center",
  "untangled 40 meters of network cable",
];

const BEG: Outcome[] = [
  {
    weight: 15,
    min: 0,
    max: 0,
    lines: [
      "Everyone walked past you.",
      "A pigeon stole the only coin in your cup.",
      "Someone handed you a coupon. It expired.",
    ],
  },
  {
    weight: 60,
    min: 5,
    max: 30,
    lines: [
      "A kind stranger tossed you some coins.",
      "A dev felt bad for you.",
      "Someone paid you to go away.",
    ],
  },
  {
    weight: 10,
    min: 60,
    max: 120,
    lines: [
      "A whale dropped a fat stack in your cup.",
      "A lottery winner was feeling generous.",
    ],
  },
];

type Place = { id: string; name: string; emoji: string; outcomes: Outcome[] };

export const PLACES: Place[] = [
  {
    id: "couch",
    name: "the couch",
    emoji: "🛋️",
    outcomes: [
      { weight: 80, min: 10, max: 60, lines: ["Coins between the cushions."] },
      { weight: 20, min: 0, max: 0, lines: ["Just crumbs and a TV remote."] },
    ],
  },
  {
    id: "dumpster",
    name: "a dumpster",
    emoji: "🗑️",
    outcomes: [
      {
        weight: 55,
        min: 20,
        max: 120,
        lines: ["Someone threw away a full wallet."],
      },
      { weight: 30, min: 0, max: 0, lines: ["It smelled. That's it."] },
      {
        weight: 15,
        min: -60,
        max: -20,
        lines: ["A raccoon bit you. The vet bill hurt."],
      },
    ],
  },
  {
    id: "serverroom",
    name: "the server room",
    emoji: "🖥️",
    outcomes: [
      {
        weight: 50,
        min: 40,
        max: 200,
        lines: ["You found a forgotten crypto wallet on a hard drive."],
      },
      {
        weight: 30,
        min: 0,
        max: 0,
        lines: ["Only blinking lights and fan noise."],
      },
      {
        weight: 20,
        min: -100,
        max: -40,
        lines: ["Security caught you. You paid the fine."],
      },
    ],
  },
  {
    id: "car",
    name: "an old car",
    emoji: "🚗",
    outcomes: [
      {
        weight: 75,
        min: 15,
        max: 90,
        lines: ["Loose change in the cup holder."],
      },
      { weight: 25, min: 0, max: 0, lines: ["Just parking tickets."] },
    ],
  },
  {
    id: "attic",
    name: "the attic",
    emoji: "🏚️",
    outcomes: [
      { weight: 60, min: 30, max: 150, lines: ["An old coin collection."] },
      { weight: 30, min: 0, max: 0, lines: ["Dust. Lots of dust."] },
      {
        weight: 10,
        min: -50,
        max: -20,
        lines: ["You fell through the floor and paid for repairs."],
      },
    ],
  },
];

type Kind = keyof typeof EARN_COOLDOWN;
const COLUMN = {
  dig: "lastDigAt",
  work: "lastWorkAt",
  beg: "lastBegAt",
  search: "lastSearchAt",
} as const satisfies Record<Kind, keyof Account>;

// Claims the cooldown and pays one roll, all in one transaction.
async function earn(
  id: string,
  kind: Kind,
  waitTitle: string,
  produce: () => { amount: number; title: string; text: string; big?: boolean },
): Promise<CoinResult> {
  return db.transaction(async (tx) => {
    const acc = await one(tx, id);
    const next = acc[COLUMN[kind]] + EARN_COOLDOWN[kind];
    const now = Date.now();
    if (next > now) return refused(waitTitle, `Try again ${readyAt(next)}.`);
    const out = produce();
    const amount =
      out.amount > 0 ? out.amount * rush() : Math.max(out.amount, -acc.wallet);
    await tx
      .update(coinAccount)
      .set({ [COLUMN[kind]]: now })
      .where(eq(coinAccount.memberId, id));
    if (amount) await addWallet(tx, id, amount);
    return {
      ok: true,
      tone:
        amount < 0 ? "lose" : out.big ? "jackpot" : amount > 0 ? "win" : "info",
      title: `${out.title}  ${amount > 0 ? "+" : ""}${amount ? fmt(amount) : "0"} 🪙`,
      text: `${out.text}${amount > 0 ? rushNote() : ""}`,
      fields: [{ name: "Wallet", value: fmt(acc.wallet + amount) }],
    };
  });
}

export const EarnService = {
  dig(id: string) {
    return earn(id, "dig", "⏳ Your shovel needs a rest", () => {
      const o = pick(DIG);
      return {
        amount: roll(o.min, o.max),
        title:
          o.min >= 2_000
            ? "🏺 RELIC FOUND"
            : o.min >= 200
              ? "💰 TREASURE"
              : "⛏️ DUG UP",
        text: `You dug up **${line(o.lines)}**.`,
        big: o.min >= 200,
      };
    });
  },

  work(id: string) {
    return earn(id, "work", "⏳ Your shift isn't over", () => ({
      amount: roll(500, 900),
      title: "💼 PAYDAY",
      text: `You ${line(JOBS)}. Come back in an hour for your next shift.`,
    }));
  },

  beg(id: string) {
    return earn(id, "beg", "⏳ People are tired of you", () => {
      const o = pick(BEG);
      return {
        amount: roll(o.min, o.max),
        title: "🥺 BEGGING",
        text: line(o.lines),
        big: o.min >= 60,
      };
    });
  },

  search(id: string, placeId: string) {
    const place = PLACES.find((p) => p.id === placeId) ?? PLACES[0]!;
    return earn(id, "search", "⏳ You just searched", () => {
      const o = pick(place.outcomes);
      return {
        amount: roll(o.min, o.max),
        title: `${place.emoji} SEARCHED ${place.name.toUpperCase()}`,
        text: line(o.lines),
      };
    });
  },

  async searchReadyAt(id: string): Promise<number> {
    const acc = await db.transaction((tx) => one(tx, id));
    return acc.lastSearchAt + EARN_COOLDOWN.search;
  },
};
