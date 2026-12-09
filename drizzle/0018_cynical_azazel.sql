CREATE TABLE "coin_companies" (
	"symbol" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"owner_id" text NOT NULL,
	"vol" double precision NOT NULL,
	"created_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "gift_day" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "gifts_today" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "last_weekly_at" bigint DEFAULT 0 NOT NULL;