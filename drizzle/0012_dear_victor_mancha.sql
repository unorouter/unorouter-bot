CREATE TABLE "coin_accounts" (
	"member_id" text PRIMARY KEY NOT NULL,
	"wallet" bigint DEFAULT 0 NOT NULL,
	"bank" bigint DEFAULT 0 NOT NULL,
	"streak" integer DEFAULT 0 NOT NULL,
	"last_daily_at" bigint DEFAULT 0 NOT NULL,
	"last_fish_at" bigint DEFAULT 0 NOT NULL,
	"last_rob_at" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
