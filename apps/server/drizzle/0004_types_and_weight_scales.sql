CREATE TABLE "area_types" (
	"workspace_id" uuid NOT NULL,
	"area_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"weight_scale_id" uuid,
	CONSTRAINT "area_types_area_id_type_id_pk" PRIMARY KEY("area_id","type_id")
);
--> statement-breakpoint
ALTER TABLE "weight_steps" ALTER COLUMN "value" SET DATA TYPE numeric(10, 2);--> statement-breakpoint
ALTER TABLE "areas" ADD COLUMN "default_type_id" uuid;--> statement-breakpoint
ALTER TABLE "weight_scales" ADD COLUMN "unit" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_item_types" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "work_item_types" ADD COLUMN "attribute_rules" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "area_types" ADD CONSTRAINT "area_types_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "area_types" ADD CONSTRAINT "area_types_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "area_types" ADD CONSTRAINT "area_types_type_id_work_item_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."work_item_types"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "area_types" ADD CONSTRAINT "area_types_weight_scale_id_weight_scales_id_fk" FOREIGN KEY ("weight_scale_id") REFERENCES "public"."weight_scales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "area_types_type_id_index" ON "area_types" USING btree ("type_id");--> statement-breakpoint
CREATE INDEX "area_types_workspace_id_index" ON "area_types" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_default_type_id_work_item_types_id_fk" FOREIGN KEY ("default_type_id") REFERENCES "public"."work_item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "statuses_type_name" ON "statuses" USING btree ("type_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "weight_steps_scale_label" ON "weight_steps" USING btree ("scale_id",lower("label"));--> statement-breakpoint
-- Existing areas allow every type of their workspace; the first type in the workspace order is the
-- default. New areas get the same from the area create handler.
INSERT INTO area_types (workspace_id, area_id, type_id)
  SELECT a.workspace_id, a.id, t.id FROM areas a JOIN work_item_types t ON t.workspace_id = a.workspace_id;
--> statement-breakpoint
UPDATE areas SET default_type_id = (
  SELECT t.id FROM work_item_types t WHERE t.workspace_id = areas.workspace_id ORDER BY t.position LIMIT 1
);
