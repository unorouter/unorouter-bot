CREATE TABLE "coin_stakes" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"created_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
