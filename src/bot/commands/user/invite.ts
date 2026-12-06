import { InviteService } from "@/core/services/invites/invite.service";
import { REWARDS, formatDollars } from "@/shared/config/rewards";
import { CommandInteraction, GuildMember, MessageFlags } from "discord.js";
import { Discord, Slash } from "discordx";

@Discord()
export class InviteCommand {
  @Slash({
    name: "invite",
    description: "Get your personal invite link so joins count for you",
    dmPermission: false,
  })
  async invite(interaction: CommandInteraction) {
    const member = interaction.member;
    if (!(member instanceof GuildMember)) return;
    await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

    const link = await InviteService.personalLink(member);
    if (!link) {
      await interaction.editReply(
        "Could not create your link right now. Try again in a minute.",
      );
      return;
    }
    const reward =
      REWARDS.invite > 0
        ? ` Each new member who joins through it and accepts the rules earns you $${formatDollars(REWARDS.invite)}.`
        : "";
    await interaction.editReply(
      `Your personal invite link is ${link}\nShare this one instead of the server's Invite button, which sends a link that is not yours.${reward}`,
    );
  }
}
