export type Rarity = "COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY";

export type Species = {
  id: string;
  name: string;
  emoji: string;
  rarity: Rarity;
  minKg: number;
  maxKg: number;
  coinsPerKg: number;
};

export const RARITY_WEIGHT: Record<Rarity, number> = {
  COMMON: 55,
  UNCOMMON: 27,
  RARE: 12,
  EPIC: 5,
  LEGENDARY: 1,
};

// Aquarium income per species held, per hour.
export const RARITY_INCOME: Record<Rarity, number> = {
  COMMON: 2,
  UNCOMMON: 5,
  RARE: 12,
  EPIC: 30,
  LEGENDARY: 100,
};

export const SPECIES: Species[] = [
  {
    id: "sardine",
    name: "Sardine",
    emoji: "🐟",
    rarity: "COMMON",
    minKg: 0.05,
    maxKg: 0.3,
    coinsPerKg: 120,
  },
  {
    id: "anchovy",
    name: "Anchovy",
    emoji: "🐟",
    rarity: "COMMON",
    minKg: 0.02,
    maxKg: 0.2,
    coinsPerKg: 150,
  },
  {
    id: "perch",
    name: "Perch",
    emoji: "🐟",
    rarity: "COMMON",
    minKg: 0.2,
    maxKg: 1.5,
    coinsPerKg: 30,
  },
  {
    id: "carp",
    name: "Carp",
    emoji: "🐟",
    rarity: "COMMON",
    minKg: 1,
    maxKg: 8,
    coinsPerKg: 6,
  },
  {
    id: "clownfish",
    name: "Clownfish",
    emoji: "🐠",
    rarity: "UNCOMMON",
    minKg: 0.1,
    maxKg: 0.4,
    coinsPerKg: 250,
  },
  {
    id: "salmon",
    name: "Salmon",
    emoji: "🐠",
    rarity: "UNCOMMON",
    minKg: 2,
    maxKg: 14,
    coinsPerKg: 9,
  },
  {
    id: "pufferfish",
    name: "Pufferfish",
    emoji: "🐡",
    rarity: "UNCOMMON",
    minKg: 0.5,
    maxKg: 3,
    coinsPerKg: 40,
  },
  {
    id: "octopus",
    name: "Octopus",
    emoji: "🐙",
    rarity: "RARE",
    minKg: 3,
    maxKg: 25,
    coinsPerKg: 12,
  },
  {
    id: "tuna",
    name: "Bluefin Tuna",
    emoji: "🐟",
    rarity: "RARE",
    minKg: 30,
    maxKg: 140,
    coinsPerKg: 3,
  },
  {
    id: "squid",
    name: "Giant Squid",
    emoji: "🦑",
    rarity: "EPIC",
    minKg: 40,
    maxKg: 220,
    coinsPerKg: 6,
  },
  {
    id: "shark",
    name: "Great White",
    emoji: "🦈",
    rarity: "EPIC",
    minKg: 300,
    maxKg: 900,
    coinsPerKg: 2,
  },
  {
    id: "koi",
    name: "Golden Koi",
    emoji: "✨",
    rarity: "EPIC",
    minKg: 2,
    maxKg: 10,
    coinsPerKg: 90,
  },
  {
    id: "whale",
    name: "Blue Whale",
    emoji: "🐋",
    rarity: "LEGENDARY",
    minKg: 800,
    maxKg: 1900,
    coinsPerKg: 4,
  },
  {
    id: "kraken",
    name: "Kraken",
    emoji: "🦑",
    rarity: "LEGENDARY",
    minKg: 400,
    maxKg: 1500,
    coinsPerKg: 6,
  },
];

export type Rod = {
  name: string;
  price: number;
  maxKg: number;
  cooldownMin: number;
};

export const RODS: Rod[] = [
  { name: "Twig Rod", price: 0, maxKg: 6, cooldownMin: 10 },
  { name: "Bamboo Rod", price: 1_500, maxKg: 20, cooldownMin: 8 },
  { name: "Fiberglass Rod", price: 6_000, maxKg: 60, cooldownMin: 6 },
  { name: "Carbon Rod", price: 20_000, maxKg: 250, cooldownMin: 4 },
  { name: "Mythril Rod", price: 60_000, maxKg: 1_000, cooldownMin: 3 },
  { name: "Poseidon's Trident", price: 180_000, maxKg: 2_000, cooldownMin: 2 },
];

export const BAIT_PRICE = 60;

export type QuestKind = {
  id: string;
  label: (n: number) => string;
  min: number;
  max: number;
  rewardPer: number;
};

// Heist and drop quests can only be done with other people around.
export const QUESTS: QuestKind[] = [
  {
    id: "fish",
    label: (n) => `Catch ${n} fish`,
    min: 4,
    max: 8,
    rewardPer: 70,
  },
  {
    id: "flipwin",
    label: (n) => `Win ${n} coinflips`,
    min: 3,
    max: 6,
    rewardPer: 90,
  },
  {
    id: "crash2x",
    label: (n) => `Cash out a crash at 2x or higher ${n} times`,
    min: 2,
    max: 4,
    rewardPer: 150,
  },
  {
    id: "drop",
    label: (n) => `Grab ${n} chat drop${n === 1 ? "" : "s"}`,
    min: 1,
    max: 2,
    rewardPer: 350,
  },
  {
    id: "heist",
    label: (n) => `Join ${n} heist${n === 1 ? "" : "s"} with other players`,
    min: 1,
    max: 2,
    rewardPer: 400,
  },
  {
    id: "box",
    label: (n) => `Open ${n} mystery boxes`,
    min: 3,
    max: 5,
    rewardPer: 60,
  },
];

export const BOUNTY_REWARD = 2_500;

export function isoWeek(now = new Date()): number {
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return (
    d.getUTCFullYear() * 100 +
    Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7)
  );
}

// The same species and minimum weight for everyone all week.
export function weeklyBounty(week = isoWeek()): {
  species: Species;
  minKg: number;
} {
  const pool = SPECIES.filter(
    (s) => s.rarity === "UNCOMMON" || s.rarity === "RARE",
  );
  const species = pool[week % pool.length]!;
  const minKg =
    Math.round((species.minKg + (species.maxKg - species.minKg) * 0.6) * 10) /
    10;
  return { species, minKg };
}

// Saturday and Sunday UTC.
export function weekendRush(now = new Date()): boolean {
  const day = now.getUTCDay();
  return day === 0 || day === 6;
}

export const RUSH_MULTIPLIER = 2;
