CREATE TABLE "coin_creatures" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"creature" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"xp" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coin_lottery_draws" (
	"day" text PRIMARY KEY NOT NULL,
	"winner_id" text,
	"pot" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coin_lottery_tickets" (
	"id" serial PRIMARY KEY NOT NULL,
	"day" text NOT NULL,
	"member_id" text NOT NULL,
	"tickets" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "team" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "crates" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "last_hunt_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "last_battle_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_coin_creatures_member_creature" ON "coin_creatures" USING btree ("member_id","creature");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_coin_lottery_day_member" ON "coin_lottery_tickets" USING btree ("day","member_id");