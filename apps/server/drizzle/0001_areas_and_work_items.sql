CREATE TYPE "public"."priority" AS ENUM('urgent', 'high', 'medium', 'low', 'none');--> statement-breakpoint
CREATE TYPE "public"."status_group" AS ENUM('backlog', 'unstarted', 'started', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "area_orders" (
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"area_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "area_orders_user_id_area_id_pk" PRIMARY KEY("user_id","area_id")
);
--> statement-breakpoint
CREATE TABLE "areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"key" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"emoji" text,
	"color" text,
	"archived_at" timestamp with time zone,
	"work_item_counter" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "statuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"name" text NOT NULL,
	"group" "status_group" NOT NULL,
	"color" text NOT NULL,
	"position" integer NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sub_area_orders" (
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"sub_area_id" uuid NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "sub_area_orders_user_id_sub_area_id_pk" PRIMARY KEY("user_id","sub_area_id")
);
--> statement-breakpoint
CREATE TABLE "sub_areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"area_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weight_scales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "weight_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scale_id" uuid NOT NULL,
	"label" text NOT NULL,
	"value" integer,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_item_labels" (
	"workspace_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	CONSTRAINT "work_item_labels_work_item_id_label_id_pk" PRIMARY KEY("work_item_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "work_item_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"icon" text NOT NULL,
	"color" text NOT NULL,
	"weight_scale_id" uuid,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"area_id" uuid NOT NULL,
	"sub_area_id" uuid,
	"number" integer NOT NULL,
	"type_id" uuid NOT NULL,
	"status_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"assignee_id" text,
	"start_date" date,
	"due_date" date,
	"priority" "priority" DEFAULT 'none' NOT NULL,
	"weight_step_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "area_orders" ADD CONSTRAINT "area_orders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "area_orders" ADD CONSTRAINT "area_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "area_orders" ADD CONSTRAINT "area_orders_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "labels" ADD CONSTRAINT "labels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statuses" ADD CONSTRAINT "statuses_type_id_work_item_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."work_item_types"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_area_orders" ADD CONSTRAINT "sub_area_orders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_area_orders" ADD CONSTRAINT "sub_area_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_area_orders" ADD CONSTRAINT "sub_area_orders_sub_area_id_sub_areas_id_fk" FOREIGN KEY ("sub_area_id") REFERENCES "public"."sub_areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_areas" ADD CONSTRAINT "sub_areas_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sub_areas" ADD CONSTRAINT "sub_areas_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weight_scales" ADD CONSTRAINT "weight_scales_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weight_steps" ADD CONSTRAINT "weight_steps_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weight_steps" ADD CONSTRAINT "weight_steps_scale_id_weight_scales_id_fk" FOREIGN KEY ("scale_id") REFERENCES "public"."weight_scales"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_labels" ADD CONSTRAINT "work_item_labels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_labels" ADD CONSTRAINT "work_item_labels_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_labels" ADD CONSTRAINT "work_item_labels_label_id_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_types" ADD CONSTRAINT "work_item_types_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_types" ADD CONSTRAINT "work_item_types_weight_scale_id_weight_scales_id_fk" FOREIGN KEY ("weight_scale_id") REFERENCES "public"."weight_scales"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_sub_area_id_sub_areas_id_fk" FOREIGN KEY ("sub_area_id") REFERENCES "public"."sub_areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_type_id_work_item_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."work_item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_status_id_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_weight_step_id_weight_steps_id_fk" FOREIGN KEY ("weight_step_id") REFERENCES "public"."weight_steps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "area_orders_workspace_id_index" ON "area_orders" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "areas_workspace_name" ON "areas" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "areas_workspace_key" ON "areas" USING btree ("workspace_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "labels_workspace_name" ON "labels" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "statuses_type_id_index" ON "statuses" USING btree ("type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "statuses_one_default_per_type" ON "statuses" USING btree ("type_id") WHERE "statuses"."is_default";--> statement-breakpoint
CREATE INDEX "sub_area_orders_workspace_id_index" ON "sub_area_orders" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sub_areas_area_name" ON "sub_areas" USING btree ("area_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "weight_scales_workspace_name" ON "weight_scales" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "weight_steps_scale_id_index" ON "weight_steps" USING btree ("scale_id");--> statement-breakpoint
CREATE INDEX "work_item_labels_label_id_index" ON "work_item_labels" USING btree ("label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_types_workspace_name" ON "work_item_types" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "work_items_area_number" ON "work_items" USING btree ("area_id","number");--> statement-breakpoint
CREATE INDEX "work_items_workspace_id_index" ON "work_items" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "work_items_sub_area_id_index" ON "work_items" USING btree ("sub_area_id");--> statement-breakpoint
CREATE INDEX "work_items_assignee_id_index" ON "work_items" USING btree ("assignee_id");
--> statement-breakpoint
-- Starter data (types, statuses, weight scale) for the workspaces that exist already; new ones get
-- it from the workspace create handler (src/workspaces/starter-data.ts). Keep both in step.
DO $$
DECLARE
  w record;
  scale uuid;
  ty uuid;
BEGIN
  FOR w IN SELECT id FROM workspaces LOOP
    INSERT INTO weight_scales (workspace_id, name) VALUES (w.id, 'Size') RETURNING id INTO scale;
    INSERT INTO weight_steps (workspace_id, scale_id, label, value, position) VALUES
      (w.id, scale, 'Small', 1, 0), (w.id, scale, 'Medium', 2, 1), (w.id, scale, 'Large', 3, 2);
    INSERT INTO work_item_types (workspace_id, name, icon, color, weight_scale_id, position)
      VALUES (w.id, 'Task', 'IconCircleCheck', 'blue', scale, 0) RETURNING id INTO ty;
    INSERT INTO statuses (workspace_id, type_id, name, "group", color, position, is_default) VALUES
      (w.id, ty, 'Backlog', 'backlog', 'gray', 0, true),
      (w.id, ty, 'Todo', 'unstarted', 'dark', 1, false),
      (w.id, ty, 'In Progress', 'started', 'orange', 2, false),
      (w.id, ty, 'Done', 'completed', 'green', 3, false),
      (w.id, ty, 'Cancelled', 'cancelled', 'red', 4, false);
    INSERT INTO work_item_types (workspace_id, name, icon, color, weight_scale_id, position)
      VALUES (w.id, 'Issue', 'IconAlertCircle', 'red', NULL, 1) RETURNING id INTO ty;
    INSERT INTO statuses (workspace_id, type_id, name, "group", color, position, is_default) VALUES
      (w.id, ty, 'New', 'backlog', 'gray', 0, true),
      (w.id, ty, 'Investigating', 'started', 'orange', 1, false),
      (w.id, ty, 'Resolved', 'completed', 'green', 2, false),
      (w.id, ty, 'Not a problem', 'cancelled', 'red', 3, false);
    INSERT INTO work_item_types (workspace_id, name, icon, color, weight_scale_id, position)
      VALUES (w.id, 'Epic', 'IconStack2', 'grape', scale, 2) RETURNING id INTO ty;
    INSERT INTO statuses (workspace_id, type_id, name, "group", color, position, is_default) VALUES
      (w.id, ty, 'Backlog', 'backlog', 'gray', 0, true),
      (w.id, ty, 'Todo', 'unstarted', 'dark', 1, false),
      (w.id, ty, 'In Progress', 'started', 'orange', 2, false),
      (w.id, ty, 'Done', 'completed', 'green', 3, false),
      (w.id, ty, 'Cancelled', 'cancelled', 'red', 4, false);
  END LOOP;
END $$;
