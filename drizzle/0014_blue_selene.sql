ALTER TABLE "coin_accounts" ADD COLUMN "pay_day" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "paid_today" bigint DEFAULT 0 NOT NULL;