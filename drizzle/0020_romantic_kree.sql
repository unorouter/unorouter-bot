CREATE TABLE "coin_rigs" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"tier" integer NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coin_accounts" ADD COLUMN "mining_collected_at" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_coin_rigs_member_tier" ON "coin_rigs" USING btree ("member_id","tier");