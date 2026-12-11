CREATE TYPE "public"."actor_kind" AS ENUM('member', 'intake', 'ai', 'system');--> statement-breakpoint
CREATE TABLE "activity_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"field" text,
	"ref_item_id" uuid,
	"from_value" jsonb,
	"to_value" jsonb,
	"cascaded" boolean DEFAULT false NOT NULL,
	"cause" jsonb,
	"actor_kind" "actor_kind" NOT NULL,
	"user_id" text,
	"api_token_id" uuid,
	"intake_id" uuid,
	"actor_name" text NOT NULL,
	"api_token_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"touched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activity_entries" ADD CONSTRAINT "activity_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_entries" ADD CONSTRAINT "activity_entries_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_entries" ADD CONSTRAINT "activity_entries_ref_item_id_work_items_id_fk" FOREIGN KEY ("ref_item_id") REFERENCES "public"."work_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_entries" ADD CONSTRAINT "activity_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "activity_entries" ADD CONSTRAINT "activity_entries_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_entries_work_item_id_created_at_id_index" ON "activity_entries" USING btree ("work_item_id","created_at","id");--> statement-breakpoint
CREATE INDEX "activity_entries_workspace_id_index" ON "activity_entries" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "activity_entries_ref_item_id_index" ON "activity_entries" USING btree ("ref_item_id");
--> statement-breakpoint
-- Earlier changes can't be reconstructed: every existing work item gets its "created" entry.
INSERT INTO "activity_entries" ("workspace_id", "work_item_id", "kind", "actor_kind", "user_id", "actor_name", "created_at", "touched_at")
SELECT w."workspace_id", w."id", 'created',
  CASE WHEN w."created_by" IS NULL THEN 'system'::"actor_kind" ELSE 'member'::"actor_kind" END,
  w."created_by", COALESCE(u."name", 'Leeroy'), w."created_at", w."created_at"
FROM "work_items" w LEFT JOIN "users" u ON u."id" = w."created_by";
