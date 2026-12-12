import { db } from "@/lib/db";
import { discordMessage } from "@/lib/db-schema";
import { logger } from "@/lib/logger";
import dayjs from "dayjs";
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildBasedChannel,
  type Message,
  type PartialMessage,
  type Snowflake,
} from "discord.js";
import { and, inArray, isNull, lt, sql } from "drizzle-orm";

export const MESSAGE_RETENTION_DAYS =
  Number(process.env.DISCORD_MESSAGE_RETENTION_DAYS) || 90;

const LOGGED_TYPES = new Set<ChannelType>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.PublicThread,
  ChannelType.AnnouncementThread,
]);

const ts = (d: Date | number) => dayjs(d).toISOString();

// Only what @everyone can read is logged, which leaves out tickets, jail, staff
// channels and private threads without a list to maintain.
export function isLoggedChannel(
  channel: GuildBasedChannel | null | undefined,
): boolean {
  if (!channel || !LOGGED_TYPES.has(channel.type)) return false;
  const everyone = channel.guild.roles.everyone;
  return (
    channel.permissionsFor(everyone)?.has(PermissionFlagsBits.ViewChannel) ??
    false
  );
}

function row(message: Message<true>) {
  return {
    messageId: message.id,
    guildId: message.guildId,
    channelId: message.channelId,
    channelName: message.channel.name,
    authorId: message.author.id,
    authorName: message.member?.displayName ?? message.author.username,
    isBot: message.author.bot,
    content: message.content ?? "",
    referenceId: message.reference?.messageId ?? null,
    attachmentUrls: [...message.attachments.values()].map((a) => a.url),
    createdAt: ts(message.createdTimestamp),
    editedAt: message.editedTimestamp ? ts(message.editedTimestamp) : null,
  };
}

export class MessageLogService {
  static async store(message: Message): Promise<void> {
    if (!message.inGuild() || !isLoggedChannel(message.channel)) return;
    await this.upsert([message]);
  }

  static async upsert(messages: Message<true>[]): Promise<void> {
    if (messages.length === 0) return;
    await db
      .insert(discordMessage)
      .values(messages.map(row))
      .onConflictDoUpdate({
        target: discordMessage.messageId,
        set: {
          content: sql`excluded.content`,
          authorName: sql`excluded.author_name`,
          channelName: sql`excluded.channel_name`,
          attachmentUrls: sql`excluded.attachment_urls`,
          editedAt: sql`excluded.edited_at`,
        },
      })
      .catch((e) =>
        logger.error("Message log upsert failed", { error: String(e) }),
      );
  }

  static async markDeleted(ids: Snowflake[]): Promise<void> {
    if (ids.length === 0) return;
    await db
      .update(discordMessage)
      .set({ deletedAt: ts(Date.now()) })
      .where(
        and(
          inArray(discordMessage.messageId, ids),
          isNull(discordMessage.deletedAt),
        ),
      )
      .catch((e) =>
        logger.error("Message log delete mark failed", { error: String(e) }),
      );
  }

  static async onDelete(message: Message | PartialMessage): Promise<void> {
    await this.markDeleted([message.id]);
  }

  static async onBulkDelete(ids: Iterable<Snowflake>): Promise<void> {
    await this.markDeleted([...ids]);
  }

  static async prune(): Promise<void> {
    const cutoff = ts(
      dayjs().subtract(MESSAGE_RETENTION_DAYS, "day").valueOf(),
    );
    const removed = await db
      .delete(discordMessage)
      .where(lt(discordMessage.createdAt, cutoff))
      .returning({ id: discordMessage.messageId })
      .catch((e) => {
        logger.error("Message log prune failed", { error: String(e) });
        return [];
      });
    if (removed.length > 0)
      logger.info("Message log pruned", { removed: removed.length });
  }

  static startCron(): void {
    void this.prune();
    setInterval(() => void this.prune(), 60 * 60 * 1000);
  }

  // Pages each readable channel and thread back to the cutoff. Upserts make a
  // rerun safe, and discord.js queues requests behind its own rate limiter.
  static async backfill(
    guild: Guild,
    days: number,
    progress: (line: string) => Promise<void>,
  ): Promise<{ channels: number; messages: number }> {
    const cutoff = dayjs().subtract(days, "day").valueOf();
    const targets: GuildBasedChannel[] = [];

    const channels = await guild.channels.fetch();
    for (const channel of channels.values()) {
      if (!channel) continue;
      if (isLoggedChannel(channel)) targets.push(channel);
      if (
        channel.type === ChannelType.GuildText ||
        channel.type === ChannelType.GuildAnnouncement ||
        channel.type === ChannelType.GuildForum
      ) {
        const everyone = guild.roles.everyone;
        if (
          !channel
            .permissionsFor(everyone)
            ?.has(PermissionFlagsBits.ViewChannel)
        )
          continue;
        let before: string | undefined;
        for (;;) {
          const archived = await channel.threads
            .fetchArchived({ type: "public", limit: 100, before })
            .catch(() => null);
          if (!archived) break;
          targets.push(...archived.threads.values());
          const last = archived.threads.last();
          if (!archived.hasMore || !last?.archiveTimestamp) break;
          if (last.archiveTimestamp < cutoff) break;
          before = last.id;
        }
      }
    }
    const active = await guild.channels.fetchActiveThreads().catch(() => null);
    if (active) targets.push(...active.threads.values());

    const seen = new Set<string>();
    let total = 0;
    let done = 0;
    for (const channel of targets) {
      if (seen.has(channel.id) || !isLoggedChannel(channel)) continue;
      seen.add(channel.id);
      if (!channel.isTextBased()) continue;
      let before: string | undefined;
      let count = 0;
      for (;;) {
        const page = await channel.messages
          .fetch({ limit: 100, before })
          .catch((e) => {
            logger.warn("Backfill page failed", {
              channel: channel.id,
              error: String(e),
            });
            return null;
          });
        if (!page || page.size === 0) break;
        const fresh = [...page.values()].filter(
          (m): m is Message<true> =>
            m.inGuild() && m.createdTimestamp >= cutoff,
        );
        await this.upsert(fresh);
        count += fresh.length;
        const oldest = page.last();
        if (!oldest || oldest.createdTimestamp < cutoff || page.size < 100)
          break;
        before = oldest.id;
      }
      total += count;
      done++;
      if (count > 0)
        logger.info("Backfill channel done", { channel: channel.name, count });
      if (done % 25 === 0)
        await progress(`${done} channels, ${total} messages so far`);
    }
    return { channels: done, messages: total };
  }
}
