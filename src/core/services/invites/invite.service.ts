import { db } from "@/lib/db";
import {
  inviteJoin,
  inviteSeed,
  member,
  memberGuild,
  personalInvite,
  rewardClaim,
} from "@/lib/db-schema";
import { logger } from "@/lib/logger";
import { MemberDataService } from "@/core/services/members/member-data.service";
import { GrantService } from "@/core/services/grant/grant.service";
import { REWARDS, dollarsToQuota } from "@/shared/config/rewards";
import type { Guild, GuildMember, Invite } from "discord.js";
import { and, count, eq } from "drizzle-orm";

const INVITE_GRANT_DOLLARS = REWARDS.invite;

type CachedInvite = {
  uses: number;
  maxUses: number;
  inviterId: string | null;
  inviterIsBot: boolean;
};

// guildId -> invite code -> last known state. Joins are attributed by diffing
// a fresh invites.fetch() against this snapshot.
const cache = new Map<string, Map<string, CachedInvite>>();

// Personal invite code -> the member it was made for. Discord records the bot
// as the inviter of these, so this map supplies the real one.
const owners = new Map<string, string>();

// "guildId:memberId" -> attribution held until the member accepts the server
// rules, so a join that never passes rules screening never pays its inviter.
const awaitingRules = new Map<string, { inviterId: string; code: string }>();

function snapshot(invite: Invite): CachedInvite {
  const owner = owners.get(invite.code);
  return {
    uses: invite.uses ?? 0,
    maxUses: invite.maxUses ?? 0,
    inviterId: owner ?? invite.inviterId,
    inviterIsBot: owner ? false : (invite.inviter?.bot ?? false),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// The invite code Discord recorded for a join, read from the undocumented
// search behind the Members page. Its index lags a join by up to ~2 minutes.
async function joinedViaCode(member: GuildMember): Promise<string | null> {
  for (const wait of [30_000, 30_000, 60_000, 60_000]) {
    await new Promise((r) => setTimeout(r, wait));
    const res: unknown = await member.client.rest
      .post(`/guilds/${member.guild.id}/members-search`, {
        body: { limit: 1, and_query: { user_id: { or_query: [member.id] } } },
      })
      .catch((e) => {
        logger.warn("Join source lookup failed", {
          member: member.id,
          error: String(e),
        });
        return null;
      });
    if (!isRecord(res) || !Array.isArray(res.members)) continue;
    const hit: unknown = res.members[0];
    if (isRecord(hit) && typeof hit.source_invite_code === "string") {
      return hit.source_invite_code;
    }
  }
  return null;
}

export const InviteService = {
  async primeGuild(guild: Guild): Promise<void> {
    const invites = await guild.invites.fetch().catch((e) => {
      logger.error("Invite cache prime failed", {
        guild: guild.id,
        error: String(e),
      });
      return null;
    });
    if (!invites) return;
    const rows = await db
      .select({ code: personalInvite.code, memberId: personalInvite.memberId })
      .from(personalInvite)
      .where(eq(personalInvite.guildId, guild.id));
    for (const row of rows) owners.set(row.code, row.memberId);
    const map = new Map<string, CachedInvite>();
    for (const invite of invites.values()) {
      map.set(invite.code, snapshot(invite));
    }
    cache.set(guild.id, map);
  },

  // The member's own permanent link, created once and handed back after that.
  async personalLink(member: GuildMember): Promise<string | null> {
    const guild = member.guild;
    const row = await db.query.personalInvite.findFirst({
      where: and(
        eq(personalInvite.guildId, guild.id),
        eq(personalInvite.memberId, member.id),
      ),
      columns: { code: true },
    });
    const live = cache.get(guild.id);
    if (row && (!live || live.has(row.code))) {
      return `https://discord.gg/${row.code}`;
    }

    const channel = guild.rulesChannel ?? guild.systemChannel;
    if (!channel) return null;
    const invite = await channel
      .createInvite({
        maxAge: 0,
        maxUses: 0,
        unique: true,
        reason: `Personal invite for ${member.user.username}`,
      })
      .catch((e) => {
        logger.error("Personal invite create failed", {
          member: member.id,
          error: String(e),
        });
        return null;
      });
    if (!invite) return null;

    owners.set(invite.code, member.id);
    live?.set(invite.code, snapshot(invite));
    await db
      .insert(personalInvite)
      .values({ guildId: guild.id, memberId: member.id, code: invite.code })
      .onConflictDoUpdate({
        target: [personalInvite.guildId, personalInvite.memberId],
        set: { code: invite.code },
      });
    return invite.url;
  },

  trackCreate(invite: Invite): void {
    if (!invite.guild) return;
    cache.get(invite.guild.id)?.set(invite.code, snapshot(invite));
  },

  trackDelete(invite: Invite): void {
    if (!invite.guild) return;
    const map = cache.get(invite.guild.id);
    if (!map) return;
    // inviteDelete races the guildMemberAdd that consumed a single-use invite;
    // keep the entry briefly so attribution can still see it.
    setTimeout(() => map.delete(invite.code), 15_000);
  },

  async recordJoin(member: GuildMember): Promise<void> {
    const guild = member.guild;
    // Read before anything upserts this join: the row outlives a leave, so it
    // marks a rejoin even when the first join was never credited to anyone.
    const seenBefore = await db.query.memberGuild.findFirst({
      where: and(
        eq(memberGuild.memberId, member.id),
        eq(memberGuild.guildId, guild.id),
      ),
      columns: { id: true },
    });
    const cached = cache.get(guild.id);
    const fresh = await guild.invites.fetch().catch((e) => {
      logger.error("Invite fetch on join failed", {
        guild: guild.id,
        error: String(e),
      });
      return null;
    });
    if (!fresh) return;

    const next = new Map<string, CachedInvite>();
    for (const invite of fresh.values()) {
      next.set(invite.code, snapshot(invite));
    }

    const candidates: Array<{
      code: string;
      inviterId: string | null;
      inviterIsBot: boolean;
    }> = [];
    if (cached) {
      for (const [code, inv] of next) {
        if (inv.uses > (cached.get(code)?.uses ?? 0)) {
          candidates.push({ code, ...inv });
        }
      }
      // Single-use invites vanish on consumption instead of incrementing.
      for (const [code, prev] of cached) {
        if (
          !next.has(code) &&
          prev.maxUses > 0 &&
          prev.uses === prev.maxUses - 1
        ) {
          candidates.push({ code, ...prev });
        }
      }
    }
    cache.set(guild.id, next);

    if (candidates.length === 0) return;
    if (candidates.length > 1) {
      // Detached: the lookup waits on Discord's index, the join flow must not.
      void InviteService.breakTie(member, candidates, Boolean(seenBefore));
      return;
    }
    await InviteService.attribute(member, candidates[0]!, Boolean(seenBefore));
  },

  async breakTie(
    member: GuildMember,
    candidates: Array<{
      code: string;
      inviterId: string | null;
      inviterIsBot: boolean;
    }>,
    seenBefore: boolean,
  ): Promise<void> {
    const code = await joinedViaCode(member);
    const hit = candidates.find((c) => c.code === code);
    if (!hit) {
      logger.warn("Ambiguous invite attribution, skipping", {
        guild: member.guild.id,
        member: member.id,
        codes: candidates.map((c) => c.code),
        joinedVia: code,
      });
      return;
    }
    const fresh = await member.guild.members.fetch(member.id).catch(() => null);
    if (!fresh) return;
    await InviteService.attribute(fresh, hit, seenBefore).catch((e) =>
      logger.error("Invite tie-break credit failed", {
        member: member.id,
        error: String(e),
      }),
    );
  },

  async attribute(
    member: GuildMember,
    hit: { code: string; inviterId: string | null; inviterIsBot: boolean },
    seenBefore: boolean,
  ): Promise<void> {
    const guild = member.guild;
    // Bot inviters = server-listing widgets (DISBOARD, Top.gg), not people.
    if (
      !hit.inviterId ||
      hit.inviterIsBot ||
      hit.inviterId === member.id ||
      seenBefore
    ) {
      return;
    }

    if (member.pending) {
      awaitingRules.set(`${guild.id}:${member.id}`, {
        inviterId: hit.inviterId,
        code: hit.code,
      });
      return;
    }
    await InviteService.creditJoin(member, hit.inviterId, hit.code);
  },

  async acceptRules(member: GuildMember): Promise<void> {
    const key = `${member.guild.id}:${member.id}`;
    const held = awaitingRules.get(key);
    if (!held) return;
    awaitingRules.delete(key);
    await InviteService.creditJoin(member, held.inviterId, held.code);
  },

  async creditJoin(
    member: GuildMember,
    inviterId: string,
    code: string,
  ): Promise<void> {
    const guild = member.guild;
    // invitee_id FKs to members; the join handler upserts the member only AFTER
    // attribution (to keep the invite-diff first), so ensure the member row
    // exists here before the FK insert.
    await MemberDataService.upsertMemberOnly(member);

    // Unique (guild, invitee): a rejoin conflicts and returns 0 rows, so we only
    // reconcile on a genuinely new attributed join.
    const inserted = await db
      .insert(inviteJoin)
      .values({
        guildId: guild.id,
        inviterId: inviterId,
        inviteeId: member.id,
        inviteCode: code,
      })
      .onConflictDoNothing()
      .returning({ id: inviteJoin.id });

    if (!inserted.length) return;

    await InviteService.reconcileInviter(guild.id, inviterId, member.id).catch(
      (e) =>
        logger.error("Invite reconcile failed", {
          inviter: inviterId,
          invitee: member.id,
          error: String(e),
        }),
    );
  },

  // Reconcile one inviter: earned = invite_seeds.uses + count(invite_joins); pay
  // the (earned - already-paid) gap to the inviter if linked, and advance the
  // ledger. Idempotent + backtracking: re-running only pays a newly-earned
  // invite, never re-pays, and back-pays the historical seed baseline once. The
  // per-inviter reward_claims row (source='invite', ref=inviterId) is the ledger.
  async reconcileInviter(
    guildId: string,
    inviterId: string,
    inviteeId?: string,
  ): Promise<void> {
    const quotaPerInvite = dollarsToQuota(INVITE_GRANT_DOLLARS);
    if (quotaPerInvite <= 0) return;

    // The inviter must be a known member (reward_claims.target_member_id FKs to
    // members). Inviters who left before the bot tracked them can't be rewarded.
    const known = await db.query.member.findFirst({
      where: eq(member.memberId, inviterId),
      columns: { memberId: true },
    });
    if (!known) return;

    const [seed] = await db
      .select({ uses: inviteSeed.uses })
      .from(inviteSeed)
      .where(
        and(
          eq(inviteSeed.guildId, guildId),
          eq(inviteSeed.inviterId, inviterId),
        ),
      );
    const [live] = await db
      .select({ c: count() })
      .from(inviteJoin)
      .where(
        and(
          eq(inviteJoin.guildId, guildId),
          eq(inviteJoin.inviterId, inviterId),
        ),
      );
    const earned = (seed?.uses ?? 0) + (live?.c ?? 0);
    if (earned <= 0) return;

    // Claim/find the per-inviter ledger row. earned_units = units already PAID.
    await db
      .insert(rewardClaim)
      .values({
        sourceType: "invite",
        guildId,
        targetMemberId: inviterId,
        refId: inviterId,
        status: "pending",
        earnedUnits: 0,
      })
      .onConflictDoNothing();

    const [claim] = await db
      .select({
        id: rewardClaim.id,
        earnedUnits: rewardClaim.earnedUnits,
        rewardedQuota: rewardClaim.rewardedQuota,
      })
      .from(rewardClaim)
      .where(
        and(
          eq(rewardClaim.sourceType, "invite"),
          eq(rewardClaim.guildId, guildId),
          eq(rewardClaim.targetMemberId, inviterId),
          eq(rewardClaim.refId, inviterId),
        ),
      );
    if (!claim) return;

    const paidUnits = claim.earnedUnits ?? 0;
    const owed = earned - paidUnits;
    if (owed <= 0) return;

    const owedQuota = owed * quotaPerInvite;

    // Claim the units FIRST via a conditional update: advance earned_units to
    // `earned` only if it is still `paidUnits`. Exactly one concurrent reconcile
    // wins this row; losers get 0 rows and stop, so the grant below can never
    // run twice for the same units. If the grant then fails, we roll the units
    // back so a later run retries.
    const claimedUnits = await db
      .update(rewardClaim)
      .set({ earnedUnits: earned, updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(rewardClaim.id, claim.id),
          eq(rewardClaim.earnedUnits, paidUnits),
        ),
      )
      .returning({ id: rewardClaim.id });
    if (!claimedUnits.length) return; // lost the race; the winner pays

    const result = await GrantService.grantQuota({
      targetDiscordId: inviterId,
      quota: owedQuota,
      reason:
        owed === 1 ? "invited a new member" : `invited ${owed} new members`,
      sourceType: "invite",
      sourceId: inviterId,
      grantedByDiscordId: "system",
      checkIpUnique: true,
      announceInviteeId: owed === 1 ? inviteeId : null,
    }).catch((e) => {
      logger.error("Invite reward grant failed", {
        inviter: inviterId,
        error: String(e),
      });
      return null;
    });

    // Grant failed, inviter not linked, or refused for a duplicate register IP:
    // roll the units back so a later run retries once the cause clears. Guard the
    // rollback on the value we set, so a concurrent advance isn't clobbered.
    if (!result || !result.linked || result.ipDuplicate) {
      await db
        .update(rewardClaim)
        .set({ earnedUnits: paidUnits, updatedAt: new Date().toISOString() })
        .where(
          and(
            eq(rewardClaim.id, claim.id),
            eq(rewardClaim.earnedUnits, earned),
          ),
        )
        .catch(() => {});
      return;
    }

    await db
      .update(rewardClaim)
      .set({
        status: "paid",
        rewardedQuota: claim.rewardedQuota + owedQuota,
        rewardedAt: new Date().toISOString(),
      })
      .where(eq(rewardClaim.id, claim.id))
      .catch((e) =>
        logger.error("Invite ledger advance failed", {
          inviter: inviterId,
          error: String(e),
        }),
      );
  },

  // The join-diff can miss joins (downtime, ambiguous multi-candidate diffs,
  // single-use races), and a missed join is otherwise unrecoverable: earned =
  // seed + attributed joins never catches up. Discord's per-invite `uses`
  // counters are the ground truth members see on their own links, so lift each
  // inviter's seed until seed + joins >= sum(uses) across their live invites.
  // Never lowers: a deleted invite drops out of the sum while the ledger keeps
  // history. Rejoins re-count in `uses`, accepted as the price of recovery.
  async syncSeedsFromLiveUses(guild: Guild): Promise<void> {
    const invites = await guild.invites.fetch().catch((e) => {
      logger.error("Invite fetch for seed sync failed", {
        guild: guild.id,
        error: String(e),
      });
      return null;
    });
    if (!invites) return;

    const liveUses = new Map<string, number>();
    for (const invite of invites.values()) {
      const inv = snapshot(invite);
      if (!inv.inviterId || inv.inviterIsBot || !inv.uses) continue;
      liveUses.set(
        inv.inviterId,
        (liveUses.get(inv.inviterId) ?? 0) + inv.uses,
      );
    }

    for (const [inviterId, uses] of liveUses) {
      try {
        const [seed] = await db
          .select({ uses: inviteSeed.uses })
          .from(inviteSeed)
          .where(
            and(
              eq(inviteSeed.guildId, guild.id),
              eq(inviteSeed.inviterId, inviterId),
            ),
          );
        const [live] = await db
          .select({ c: count() })
          .from(inviteJoin)
          .where(
            and(
              eq(inviteJoin.guildId, guild.id),
              eq(inviteJoin.inviterId, inviterId),
            ),
          );
        const gap = uses - ((seed?.uses ?? 0) + (live?.c ?? 0));
        if (gap <= 0) continue;
        if (seed) {
          await db
            .update(inviteSeed)
            .set({ uses: seed.uses + gap })
            .where(
              and(
                eq(inviteSeed.guildId, guild.id),
                eq(inviteSeed.inviterId, inviterId),
              ),
            );
        } else {
          await db
            .insert(inviteSeed)
            .values({ guildId: guild.id, inviterId, uses: gap })
            .onConflictDoNothing();
        }
        logger.info("Invite seed lifted from live uses", {
          guild: guild.id,
          inviter: inviterId,
          gap,
        });
      } catch (e) {
        logger.error("Invite seed sync failed", {
          guild: guild.id,
          inviter: inviterId,
          error: String(e),
        });
      }
    }
  },

  // Boot reconcile: pay any invite backlog for every inviter with a seed or a
  // live join. Best-effort per inviter.
  async reconcileAll(guildId: string): Promise<void> {
    const seedInviters = await db
      .select({ inviterId: inviteSeed.inviterId })
      .from(inviteSeed)
      .where(eq(inviteSeed.guildId, guildId));
    const joinInviters = await db
      .selectDistinct({ inviterId: inviteJoin.inviterId })
      .from(inviteJoin)
      .where(eq(inviteJoin.guildId, guildId));

    const inviters = new Set<string>();
    for (const r of seedInviters) inviters.add(r.inviterId);
    for (const r of joinInviters) inviters.add(r.inviterId);

    for (const inviterId of inviters) {
      await InviteService.reconcileInviter(guildId, inviterId).catch((e) =>
        logger.error("Invite reconcile (boot) failed", {
          inviter: inviterId,
          error: String(e),
        }),
      );
    }
  },
};
