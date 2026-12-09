ALTER TABLE "coin_accounts" ADD COLUMN "last_dig_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "last_work_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "last_beg_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "last_search_at" bigint DEFAULT 0 NOT NULL;