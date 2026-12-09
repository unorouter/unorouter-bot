CREATE TABLE "coin_holdings" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"symbol" text NOT NULL,
	"shares" integer DEFAULT 0 NOT NULL,
	"avg_cost" double precision DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coin_stocks" (
	"symbol" text PRIMARY KEY NOT NULL,
	"price" double precision NOT NULL,
	"updated_at" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coin_stock_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"price" double precision NOT NULL,
	"at" bigint NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_coin_holdings_member_symbol" ON "coin_holdings" USING btree ("member_id","symbol");--> statement-breakpoint
CREATE INDEX "idx_coin_stock_history_symbol_at" ON "coin_stock_history" USING btree ("symbol","at");