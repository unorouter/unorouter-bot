CREATE TABLE "discord_messages" (
	"message_id" text PRIMARY KEY NOT NULL,
	"guild_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text NOT NULL,
	"author_id" text NOT NULL,
	"author_name" text NOT NULL,
	"is_bot" boolean DEFAULT false NOT NULL,
	"content" text NOT NULL,
	"reference_id" text,
	"attachment_urls" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp(3) NOT NULL,
	"edited_at" timestamp(3),
	"deleted_at" timestamp(3)
);
--> statement-breakpoint
CREATE INDEX "idx_discord_messages_channel_created" ON "discord_messages" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_discord_messages_created" ON "discord_messages" USING btree ("created_at");