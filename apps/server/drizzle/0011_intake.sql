CREATE TYPE "public"."submission_status" AS ENUM('pending', 'processed', 'failed');--> statement-breakpoint
CREATE TABLE "intake_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"intake_id" uuid NOT NULL,
	"title" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"name" text,
	"email" text,
	"status" "submission_status" DEFAULT 'pending' NOT NULL,
	"work_item_id" uuid,
	"outcome" text,
	"work_item_identifier" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "intakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'form' NOT NULL,
	"area_id" uuid NOT NULL,
	"sub_area_id" uuid,
	"type_id" uuid NOT NULL,
	"status_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"daily_limit" integer DEFAULT 100 NOT NULL,
	"token_hash" text NOT NULL,
	"token_cipher" text,
	"form_title" text NOT NULL,
	"form_emoji" text,
	"form_explanation" text DEFAULT '' NOT NULL,
	"name_mode" text DEFAULT 'optional' NOT NULL,
	"email_mode" text DEFAULT 'optional' NOT NULL,
	"saw_private_source_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intakes_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "origin_intake_id" uuid;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "origin_intake_name" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "origin_submitter_name" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "origin_submitter_email" text;--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "origin_submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "intake_submissions" ADD CONSTRAINT "intake_submissions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_submissions" ADD CONSTRAINT "intake_submissions_intake_id_intakes_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."intakes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intake_submissions" ADD CONSTRAINT "intake_submissions_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_sub_area_id_sub_areas_id_fk" FOREIGN KEY ("sub_area_id") REFERENCES "public"."sub_areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_type_id_work_item_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."work_item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_status_id_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intake_submissions_intake_id_created_at_index" ON "intake_submissions" USING btree ("intake_id","created_at");--> statement-breakpoint
CREATE INDEX "intake_submissions_workspace_id_status_index" ON "intake_submissions" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "intakes_workspace_name" ON "intakes" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
ALTER TABLE "activity_entries" ADD CONSTRAINT "activity_entries_intake_id_intakes_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."intakes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_intake_id_intakes_id_fk" FOREIGN KEY ("intake_id") REFERENCES "public"."intakes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_origin_intake_id_intakes_id_fk" FOREIGN KEY ("origin_intake_id") REFERENCES "public"."intakes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_items_origin_intake_id_index" ON "work_items" USING btree ("origin_intake_id");