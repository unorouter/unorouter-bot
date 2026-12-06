CREATE TABLE "coin_aquarium" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"species" text NOT NULL,
	"best_grams" integer NOT NULL,
	"caught" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "rod" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "bait" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "aquarium_collected_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "quest_day" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "quest_kind" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "quest_progress" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "quest_target" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "quest_reward" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "quest_done" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "bounty_week" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_coin_aquarium_member_species" ON "coin_aquarium" USING btree ("member_id","species");