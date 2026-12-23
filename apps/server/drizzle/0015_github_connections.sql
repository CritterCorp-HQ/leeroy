ALTER TYPE "public"."actor_kind" ADD VALUE 'github';--> statement-breakpoint
CREATE TABLE "github_accesses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_cipher" text NOT NULL,
	"rejected_at" timestamp with time zone,
	"wait_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"access_id" uuid NOT NULL,
	"repo_id" text NOT NULL,
	"repository" text NOT NULL,
	"area_id" uuid NOT NULL,
	"sub_area_id" uuid,
	"type_id" uuid NOT NULL,
	"status_id" uuid NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"next_sync_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_error_code" text,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"synced_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"repo_id" text NOT NULL,
	"number" integer NOT NULL,
	"work_item_id" uuid,
	"repository" text NOT NULL,
	"author_login" text NOT NULL,
	"state" text NOT NULL,
	"gone" text,
	"content_hash" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "github_accesses" ADD CONSTRAINT "github_accesses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_access_id_github_accesses_id_fk" FOREIGN KEY ("access_id") REFERENCES "public"."github_accesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_sub_area_id_sub_areas_id_fk" FOREIGN KEY ("sub_area_id") REFERENCES "public"."sub_areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_type_id_work_item_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."work_item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_status_id_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_issues" ADD CONSTRAINT "github_issues_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_issues" ADD CONSTRAINT "github_issues_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "github_accesses_workspace_name" ON "github_accesses" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "github_connections_repository" ON "github_connections" USING btree ("workspace_id","repo_id");--> statement-breakpoint
CREATE INDEX "github_connections_access_id_index" ON "github_connections" USING btree ("access_id");--> statement-breakpoint
CREATE INDEX "github_connections_area_id_index" ON "github_connections" USING btree ("area_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_issues_issue" ON "github_issues" USING btree ("workspace_id","repo_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "github_issues_work_item" ON "github_issues" USING btree ("work_item_id");