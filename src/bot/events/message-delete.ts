import { MessageLogService } from "@/core/services/messages/message-log.service";
import type { ArgsOf } from "discordx";
import { Discord, On } from "discordx";

@Discord()
export class MessageDelete {
  @On({ event: "messageDelete" })
  async messageDelete([message]: ArgsOf<"messageDelete">): Promise<void> {
    await MessageLogService.onDelete(message);
  }

  @On({ event: "messageDeleteBulk" })
  async messageDeleteBulk([
    messages,
  ]: ArgsOf<"messageDeleteBulk">): Promise<void> {
    await MessageLogService.onBulkDelete(messages.keys());
  }
}
