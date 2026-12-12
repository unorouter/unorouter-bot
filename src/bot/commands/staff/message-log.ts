import { MessageDigestService } from "@/core/services/messages/message-digest.service";
import {
  MESSAGE_RETENTION_DAYS,
  MessageLogService,
} from "@/core/services/messages/message-log.service";
import { isStaff } from "@/core/utils/command.utils";
import { logger } from "@/lib/logger";
import type { GuildMember } from "discord.js";
import type { SimpleCommandMessage } from "discordx";
import { Discord, SimpleCommand } from "discordx";

@Discord()
export class MessageLog {
  @SimpleCommand({ aliases: ["backfill-messages"], prefix: "!" })
  async backfillMessages(command: SimpleCommandMessage) {
    const message = command.message;
    if (!message.guild || !isStaff(message.member as GuildMember | null))
      return;
    if (!message.channel.isSendable()) return;
    const channel = message.channel;
    const asked = Number(message.content.trim().split(/\s+/)[1]);
    const days = Math.min(
      Number.isFinite(asked) && asked > 0 ? asked : MESSAGE_RETENTION_DAYS,
      MESSAGE_RETENTION_DAYS,
    );
    await channel.send(`Backfilling the last ${days} days of public channels.`);
    const result = await MessageLogService.backfill(
      message.guild,
      days,
      async (line) => void (await channel.send(line).catch(() => {})),
    ).catch((e) => {
      logger.error("Message backfill failed", { error: String(e) });
      return null;
    });
    await channel.send(
      result
        ? `Backfill done. ${result.messages} messages from ${result.channels} channels.`
        : "Backfill failed, see the logs.",
    );
  }

  @SimpleCommand({ aliases: ["digest"], prefix: "!" })
  async digest(command: SimpleCommandMessage) {
    const message = command.message;
    if (!message.guild || !isStaff(message.member as GuildMember | null))
      return;
    if (!message.channel.isSendable()) return;
    const posted = await MessageDigestService.post(message.guild);
    if (!posted)
      await message.channel.send(
        "No digest. Either nothing was logged in the last day or the digest channel is missing.",
      );
  }
}
