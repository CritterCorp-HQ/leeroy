CREATE TABLE "api_token_ceilings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"claims" text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_token_grants" (
	"workspace_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"claims" text[] NOT NULL,
	"all_areas" boolean NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_token_grants_token_id_workspace_id_pk" PRIMARY KEY("token_id","workspace_id")
);
--> statement-breakpoint
ALTER TABLE "api_token_areas" DROP CONSTRAINT "api_token_areas_token_id_api_tokens_id_fk";
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "lifetime_days" integer;--> statement-breakpoint
ALTER TABLE "api_token_ceilings" ADD CONSTRAINT "api_token_ceilings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_grants" ADD CONSTRAINT "api_token_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_grants" ADD CONSTRAINT "api_token_grants_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_token_grants" ADD CONSTRAINT "api_token_grants_membership_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."workspace_members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_token_grants_workspace_id_user_id_index" ON "api_token_grants" USING btree ("workspace_id","user_id");--> statement-breakpoint
-- Every existing token becomes a token with exactly one grant (ADR 0117). A token whose member has
-- left was revoked then and gets none.
INSERT INTO "api_token_grants" ("workspace_id", "token_id", "user_id", "claims", "all_areas", "last_used_at", "created_at")
SELECT t."workspace_id", t."id", t."user_id", t."claims", t."all_areas", t."last_used_at", t."created_at"
FROM "api_tokens" t
JOIN "workspace_members" m ON m."workspace_id" = t."workspace_id" AND m."user_id" = t."user_id";--> statement-breakpoint
UPDATE "api_tokens" SET "lifetime_days" = GREATEST(1, ROUND(EXTRACT(EPOCH FROM ("expires_at" - "created_at")) / 86400))::integer
WHERE "expires_at" IS NOT NULL;--> statement-breakpoint
DELETE FROM "api_token_areas" a WHERE NOT EXISTS (
  SELECT 1 FROM "api_token_grants" g WHERE g."token_id" = a."token_id" AND g."workspace_id" = a."workspace_id"
);--> statement-breakpoint
ALTER TABLE "api_token_areas" ADD CONSTRAINT "api_token_areas_grant_fk" FOREIGN KEY ("token_id","workspace_id") REFERENCES "public"."api_token_grants"("token_id","workspace_id") ON DELETE cascade ON UPDATE no action;