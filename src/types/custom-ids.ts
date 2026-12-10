// Single source for every Discord component customId in the bot. Centralised so
// renames touch one place and decorator handlers + builders never drift.

// --- Static button ids (fixed string, no payload) ---
export const ButtonId = {
  // Verify channel
  ClaimConnect: "claim_connect",
  ServerTagStatus: "server_tag_status",
  GiveawayScore: "giveaway_score",
  // Ticket-panel entry buttons
  TicketOpenSupport: "ticket_open_support",
  TicketOpenBug: "ticket_open_bug",
  // Per-ticket control row
  TicketReward: "ticket_reward",
  TicketClose: "ticket_close",
  // Bug-report control row
  BugReward: "bug_reward",
  BugReject: "bug_reject",
  BugLock: "bug_lock",
  BugClose: "bug_close",
} as const;
export type ButtonId = (typeof ButtonId)[keyof typeof ButtonId];

// --- Parametric button id prefixes ("<prefix>:<id>") ---
// Use ButtonIdBuilder.<x>(arg) to format and ButtonIdPattern.<x> in the
// @ButtonComponent decorator so the regex stays in sync with the builder.
export const ButtonIdPrefix = {
  TicketRedeem: "ticket_redeem",
  BugRedeem: "bug_redeem",
  DmToggle: "dm_toggle",
  RaffleEnter: "raffle_enter",
  Coinflip: "coinflip",
  Crash: "crash",
  Box: "box",
  Heist: "heist",
  Drop: "drop",
  Shop: "shop",
  Collect: "aquarium_collect",
  Blackjack: "bj",
  Mines: "mines",
  HighLow: "hl",
  TeamAuto: "team_auto",
  Duel: "duel",
  Search: "search",
  RigBuy: "rig_buy",
  MiningCollect: "mining_collect",
} as const;

export const ButtonIdBuilder = {
  ticketRedeem: (ticketId: number) =>
    `${ButtonIdPrefix.TicketRedeem}:${ticketId}`,
  bugRedeem: (bugId: number) => `${ButtonIdPrefix.BugRedeem}:${bugId}`,
  dmToggle: (source: string) => `${ButtonIdPrefix.DmToggle}:${source}`,
  raffleEnter: (raffleId: number) =>
    `${ButtonIdPrefix.RaffleEnter}:${raffleId}`,
  coinflip: (userId: string, side: "heads" | "tails", bet: number) =>
    `${ButtonIdPrefix.Coinflip}:${userId}:${side}:${bet}`,
  crash: (gameId: number) => `${ButtonIdPrefix.Crash}:${gameId}`,
  box: (gameId: number, slot: number) =>
    `${ButtonIdPrefix.Box}:${gameId}:${slot}`,
  heist: (heistId: number) => `${ButtonIdPrefix.Heist}:${heistId}`,
  drop: (dropId: number) => `${ButtonIdPrefix.Drop}:${dropId}`,
  shop: (item: "rod" | "bait1" | "bait10") => `${ButtonIdPrefix.Shop}:${item}`,
  collect: (userId: string) => `${ButtonIdPrefix.Collect}:${userId}`,
  blackjack: (gameId: number, action: "hit" | "stand" | "double") =>
    `${ButtonIdPrefix.Blackjack}:${gameId}:${action}`,
  mines: (gameId: number, cell: number | "cash") =>
    `${ButtonIdPrefix.Mines}:${gameId}:${cell}`,
  highLow: (gameId: number, action: "hi" | "lo" | "cash") =>
    `${ButtonIdPrefix.HighLow}:${gameId}:${action}`,
  teamAuto: (userId: string) => `${ButtonIdPrefix.TeamAuto}:${userId}`,
  duel: (challenger: string, opponent: string, answer: "accept" | "decline") =>
    `${ButtonIdPrefix.Duel}:${challenger}:${opponent}:${answer}`,
  rigBuy: (tier: number) => `${ButtonIdPrefix.RigBuy}:${tier}`,
  miningCollect: (userId: string) =>
    `${ButtonIdPrefix.MiningCollect}:${userId}`,
  search: (userId: string, place: string) =>
    `${ButtonIdPrefix.Search}:${userId}:${place}`,
} as const;

export const ButtonIdPattern = {
  TicketRedeem: new RegExp(`^${ButtonIdPrefix.TicketRedeem}:\\d+$`),
  BugRedeem: new RegExp(`^${ButtonIdPrefix.BugRedeem}:\\d+$`),
  DmToggle: new RegExp(`^${ButtonIdPrefix.DmToggle}:\\w+$`),
  RaffleEnter: new RegExp(`^${ButtonIdPrefix.RaffleEnter}:\\d+$`),
  Crash: new RegExp(`^${ButtonIdPrefix.Crash}:\\d+$`),
  Box: new RegExp(`^${ButtonIdPrefix.Box}:\\d+:\\d$`),
  Heist: new RegExp(`^${ButtonIdPrefix.Heist}:\\d+$`),
  Drop: new RegExp(`^${ButtonIdPrefix.Drop}:\\d+$`),
  Shop: new RegExp(`^${ButtonIdPrefix.Shop}:(rod|bait1|bait10)$`),
  Collect: new RegExp(`^${ButtonIdPrefix.Collect}:\\d+$`),
  Blackjack: new RegExp(
    `^${ButtonIdPrefix.Blackjack}:\\d+:(hit|stand|double)$`,
  ),
  Mines: new RegExp(`^${ButtonIdPrefix.Mines}:\\d+:(\\d+|cash)$`),
  HighLow: new RegExp(`^${ButtonIdPrefix.HighLow}:\\d+:(hi|lo|cash)$`),
  TeamAuto: new RegExp(`^${ButtonIdPrefix.TeamAuto}:\\d+$`),
  RigBuy: new RegExp(`^${ButtonIdPrefix.RigBuy}:\\d$`),
  MiningCollect: new RegExp(`^${ButtonIdPrefix.MiningCollect}:\\d+$`),
  Search: new RegExp(`^${ButtonIdPrefix.Search}:\\d+:[a-z]+$`),
  Duel: new RegExp(`^${ButtonIdPrefix.Duel}:\\d+:\\d+:(accept|decline)$`),
  Coinflip: new RegExp(`^${ButtonIdPrefix.Coinflip}:\\d+:(heads|tails):\\d+$`),
} as const;

// --- Modal ids ---
// Reward modal carries 3 payload fields. Format reads like
// reward_modal:<source>:<sourceId>:<targetDiscordId>.
export const ModalIdPrefix = {
  Reward: "reward_modal",
} as const;

export const ModalIdBuilder = {
  reward: (
    source: "ticket" | "bug",
    sourceId: string,
    targetDiscordId: string,
  ) => `${ModalIdPrefix.Reward}:${source}:${sourceId}:${targetDiscordId}`,
} as const;

export const ModalIdPattern = {
  RewardTicket: new RegExp(`^${ModalIdPrefix.Reward}:ticket:`),
  RewardBug: new RegExp(`^${ModalIdPrefix.Reward}:bug:`),
} as const;

// --- Field ids inside the Reward modal ---
export const RewardModalField = {
  Tier: "reward_tier",
  Reason: "reward_reason",
  Recipient: "reward_recipient",
} as const;
