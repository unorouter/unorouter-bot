import { db } from "@/lib/db";
import { discordMessage } from "@/lib/db-schema";
import { logger } from "@/lib/logger";
import dayjs from "dayjs";
import {
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type Message,
  type PartialMessage,
  type Snowflake,
} from "discord.js";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";

export const MESSAGE_RETENTION_DAYS =
  Number(process.env.DISCORD_MESSAGE_RETENTION_DAYS) || 90;

const LOGGED_TYPES = new Set<ChannelType>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
  ChannelType.AnnouncementThread,
]);

const ts = (d: Date | number) => dayjs(d).toISOString();

// Every server channel and thread the bot can read, staff, jail, tickets and
// private threads included. Direct messages never reach this path.
export function isLoggedChannel(
  channel: GuildBasedChannel | null | undefined,
): boolean {
  if (!channel || !LOGGED_TYPES.has(channel.type)) return false;
  return channel.viewable;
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

  // Oldest stored message of a channel, so a rerun continues below it instead of
  // paging the whole history again.
  private static async oldestStored(
    channelId: Snowflake,
  ): Promise<{ id: string; at: number } | null> {
    const [first] = await db
      .select({
        id: discordMessage.messageId,
        createdAt: discordMessage.createdAt,
      })
      .from(discordMessage)
      .where(eq(discordMessage.channelId, channelId))
      .orderBy(asc(discordMessage.createdAt))
      .limit(1);
    return first
      ? { id: first.id, at: dayjs(first.createdAt).valueOf() }
      : null;
  }

  // One channel at a time and uncached, because holding every thread and
  // message of the server at once got the pod OOM killed (2026-12-13).
  private static async backfillChannel(
    channel: GuildBasedChannel,
    cutoff: number,
  ): Promise<number> {
    if (!isLoggedChannel(channel) || !channel.isTextBased()) return 0;
    const oldest = await this.oldestStored(channel.id);
    if (oldest && oldest.at <= cutoff) return 0;
    let before = oldest?.id;
    let count = 0;
    for (;;) {
      const page = await channel.messages
        .fetch({ limit: 100, before, cache: false })
        .catch((e) => {
          logger.warn("Backfill page failed", {
            channel: channel.id,
            error: String(e),
          });
          return null;
        });
      if (!page || page.size === 0) break;
      const fresh = [...page.values()].filter(
        (m): m is Message<true> => m.inGuild() && m.createdTimestamp >= cutoff,
      );
      await this.upsert(fresh);
      count += fresh.length;
      const last = page.last();
      if (!last || last.createdTimestamp < cutoff || page.size < 100) break;
      before = last.id;
    }
    if (count > 0)
      logger.info("Backfill channel done", { channel: channel.name, count });
    return count;
  }

  // Upserts and the per channel resume make a rerun safe and cheap, and
  // discord.js queues requests behind its own rate limiter.
  static async backfill(
    guild: Guild,
    days: number,
    progress: (line: string) => Promise<void>,
  ): Promise<{ channels: number; messages: number }> {
    const cutoff = dayjs().subtract(days, "day").valueOf();
    const seen = new Set<string>();
    let total = 0;
    let done = 0;
    const visit = async (channel: GuildBasedChannel) => {
      if (seen.has(channel.id)) return;
      seen.add(channel.id);
      total += await this.backfillChannel(channel, cutoff);
      done++;
      if (done % 25 === 0)
        await progress(`${done} channels, ${total} messages so far`);
    };

    const channels = await guild.channels.fetch();
    for (const channel of channels.values()) {
      if (!channel) continue;
      await visit(channel);
      if (
        channel.type !== ChannelType.GuildText &&
        channel.type !== ChannelType.GuildAnnouncement &&
        channel.type !== ChannelType.GuildForum
      )
        continue;
      if (!channel.viewable) continue;
      const types: ("public" | "private")[] =
        channel.type === ChannelType.GuildText
          ? ["public", "private"]
          : ["public"];
      for (const type of types) {
        // Public archived threads page by archive time, private ones by thread
        // id. A public thread id only turns into a time through the cache,
        // which is off here, so pass the time itself.
        let before: Date | string | undefined;
        let lastSeen: string | undefined;
        for (;;) {
          const archived = await channel.threads
            .fetchArchived({ type, limit: 100, before }, false)
            .catch(() => null);
          if (!archived) break;
          for (const thread of archived.threads.values()) {
            await visit(thread);
            channel.threads.cache.delete(thread.id);
          }
          const last = archived.threads.last();
          if (!archived.hasMore || !last?.archiveTimestamp) break;
          if (last.archiveTimestamp < cutoff || last.id === lastSeen) break;
          lastSeen = last.id;
          before =
            type === "public" ? new Date(last.archiveTimestamp) : last.id;
        }
      }
    }
    const active = await guild.channels.fetchActiveThreads().catch(() => null);
    if (active)
      for (const thread of active.threads.values()) await visit(thread);

    return { channels: done, messages: total };
  }
}
