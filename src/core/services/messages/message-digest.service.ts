import { isStaff } from "@/core/utils/command.utils";
import { db } from "@/lib/db";
import { discordMessage } from "@/lib/db-schema";
import { logger } from "@/lib/logger";
import { googleClient } from "@/shared/integrations/google-ai";
import { findTextChannel } from "@/shared/utils/channel.utils";
import { generateText, Output } from "ai";
import dayjs from "dayjs";
import { EmbedBuilder, type Client, type Guild } from "discord.js";
import { and, asc, eq, gte, isNull } from "drizzle-orm";
import { z } from "zod";

const DIGEST_CHANNEL = process.env.DIGEST_CHANNEL?.trim() || "moderator-only";
const DIGEST_HOUR_UTC = Number(process.env.DIGEST_HOUR_UTC ?? 8);
const UNANSWERED_HOURS = Number(process.env.DIGEST_UNANSWERED_HOURS) || 6;
// Gemini input budget for the transcript, well under the context limit.
const TRANSCRIPT_CHARS = 120_000;

type Row = typeof discordMessage.$inferSelect;

const MENTION_RE = /<@!?(\d+)>|<@&(\d+)>/g;

const DigestSchema = z.object({
  unanswered: z
    .array(
      z.object({
        id: z.string().describe("message id from the candidate list"),
        summary: z.string().describe("the question in one short sentence"),
      }),
    )
    .describe(
      "candidates that ask the team something real (a problem, a request, a how to) and still need an answer. Leave out chatter, rhetorical questions and questions other members already answered.",
    ),
  issues: z
    .array(
      z.object({
        title: z.string(),
        summary: z
          .string()
          .describe(
            "what is going wrong, which model or provider, one or two sentences",
          ),
        reports: z.number().describe("how many separate people raised it"),
      }),
    )
    .describe(
      "recurring problems: models, providers, errors, billing, the site or the bot. Most reported first, at most 6.",
    ),
  models: z
    .array(
      z.object({
        model: z.string(),
        sentiment: z.enum(["positive", "mixed", "negative"]),
        summary: z.string().describe("what people say about it, one sentence"),
      }),
    )
    .describe("models people discussed, at most 8"),
});

const SYSTEM = `You read a day of chat from the community server of an AI model API service and write a short staff digest. Be concrete: name models, providers and error messages as users wrote them. Never invent issues. Write plain English sentences, no markdown.`;

function jump(r: Row) {
  return `https://discord.com/channels/${r.guildId}/${r.channelId}/${r.messageId}`;
}

function clip(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 3)}...` : s;
}

export class MessageDigestService {
  static async build(guild: Guild): Promise<EmbedBuilder[] | null> {
    const since = dayjs()
      .subtract(24 + UNANSWERED_HOURS, "hour")
      .toISOString();
    const rows = await db
      .select()
      .from(discordMessage)
      .where(
        and(
          eq(discordMessage.guildId, guild.id),
          gte(discordMessage.createdAt, since),
          isNull(discordMessage.deletedAt),
        ),
      )
      .orderBy(asc(discordMessage.createdAt));
    const humans = rows.filter((r) => !r.isBot);
    if (humans.length === 0) return null;

    const staffIds = new Set(
      guild.members.cache.filter((m) => isStaff(m)).map((m) => m.id),
    );
    const staffRoleIds = new Set(
      guild.roles.cache
        .filter((r) => r.members.some((m) => staffIds.has(m.id)))
        .map((r) => r.id),
    );

    const answerBy = dayjs().subtract(UNANSWERED_HOURS, "hour");
    const candidates = humans.filter((r) => {
      if (staffIds.has(r.authorId)) return false;
      if (dayjs(r.createdAt).isAfter(answerBy)) return false;
      const mentions = [...r.content.matchAll(MENTION_RE)];
      const asksTeam = mentions.some(
        (m) => (m[1] && staffIds.has(m[1])) || (m[2] && staffRoleIds.has(m[2])),
      );
      if (!asksTeam && !r.content.includes("?")) return false;
      const deadline = dayjs(r.createdAt).add(UNANSWERED_HOURS, "hour");
      return !humans.some(
        (s) =>
          staffIds.has(s.authorId) &&
          s.channelId === r.channelId &&
          dayjs(s.createdAt).isAfter(r.createdAt) &&
          dayjs(s.createdAt).isBefore(deadline) &&
          (s.referenceId === r.messageId || s.content.includes(r.authorId)),
      );
    });
    const byId = new Map(rows.map((r) => [r.messageId, r]));

    const day = dayjs().subtract(24, "hour");
    let transcript = humans
      .filter((r) => dayjs(r.createdAt).isAfter(day))
      .map(
        (r) =>
          `[${r.messageId}] #${r.channelName} ${r.authorName}${staffIds.has(r.authorId) ? " (staff)" : ""}: ${r.content.replace(/\s+/g, " ")}`,
      )
      .join("\n");
    if (transcript.length > TRANSCRIPT_CHARS)
      transcript = transcript.slice(-TRANSCRIPT_CHARS);
    const candidateText = candidates
      .slice(-80)
      .map(
        (r) =>
          `[${r.messageId}] #${r.channelName} ${r.authorName}: ${clip(r.content.replace(/\s+/g, " "), 400)}`,
      )
      .join("\n");

    const result = await googleClient.executeWithRotation((model) =>
      generateText({
        model,
        system: SYSTEM,
        prompt: `CANDIDATE QUESTIONS WITHOUT A STAFF REPLY\n${candidateText || "(none)"}\n\nLAST 24 HOURS OF CHAT\n${transcript}`,
        output: Output.object({ schema: DigestSchema }),
        temperature: 0.2,
        maxRetries: 0,
      }),
    );
    const digest = result?.output;
    if (!digest) return null;

    const unanswered = digest.unanswered
      .map((u) => ({ u, r: byId.get(u.id) }))
      .filter(
        (x): x is { u: (typeof digest.unanswered)[number]; r: Row } => !!x.r,
      );

    const embed = new EmbedBuilder()
      .setTitle(`Daily digest ${dayjs().format("YYYY-MM-DD")}`)
      .setColor(0x5865f2)
      .setFooter({
        text: `${humans.length} messages read, ${candidates.length} questions without a staff reply after ${UNANSWERED_HOURS}h`,
      });

    const questionLines = unanswered.map(
      ({ u, r }) =>
        `[#${r.channelName}](${jump(r)}) ${r.authorName}, ${clip(u.summary, 140)}`,
    );
    embed.setDescription(
      clip(
        questionLines.length
          ? `**Unanswered questions**\n${questionLines.join("\n")}`
          : "**Unanswered questions**\nNone.",
        4000,
      ),
    );
    if (digest.issues.length)
      embed.addFields({
        name: "Recurring issues",
        value: clip(
          digest.issues
            .map(
              (i) =>
                `**${clip(i.title, 80)}** (${i.reports}) ${clip(i.summary, 200)}`,
            )
            .join("\n"),
          1024,
        ),
      });
    if (digest.models.length)
      embed.addFields({
        name: "What people think",
        value: clip(
          digest.models
            .map(
              (m) =>
                `**${clip(m.model, 40)}** ${m.sentiment}, ${clip(m.summary, 150)}`,
            )
            .join("\n"),
          1024,
        ),
      });
    return [embed];
  }

  static async post(guild: Guild): Promise<boolean> {
    const channel = findTextChannel(guild, DIGEST_CHANNEL);
    if (!channel) return false;
    const embeds = await this.build(guild).catch((e) => {
      logger.error("Digest build failed", {
        guild: guild.id,
        error: String(e),
      });
      return null;
    });
    if (!embeds) return false;
    await channel
      .send({ embeds })
      .catch((e) =>
        logger.error("Digest send failed", {
          guild: guild.id,
          error: String(e),
        }),
      );
    return true;
  }

  static startCron(client: Client): void {
    let lastDay = "";
    setInterval(
      () => {
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        if (now.getUTCHours() !== DIGEST_HOUR_UTC || lastDay === today) return;
        lastDay = today;
        for (const guild of client.guilds.cache.values()) void this.post(guild);
      },
      10 * 60 * 1000,
    );
  }
}
