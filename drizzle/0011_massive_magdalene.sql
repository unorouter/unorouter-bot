CREATE TABLE "personal_invites" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" text NOT NULL,
	"member_id" text NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_personal_invites_guild_member" ON "personal_invites" USING btree ("guild_id","member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_personal_invites_code" ON "personal_invites" USING btree ("code");