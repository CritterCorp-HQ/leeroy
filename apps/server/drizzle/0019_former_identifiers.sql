CREATE TABLE "work_item_former_identifiers" (
	"workspace_id" uuid NOT NULL,
	"work_item_id" uuid NOT NULL,
	"key" text NOT NULL,
	"number" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_item_former_identifiers_work_item_id_key_number_pk" PRIMARY KEY("work_item_id","key","number")
);
--> statement-breakpoint
ALTER TABLE "work_item_former_identifiers" ADD CONSTRAINT "work_item_former_identifiers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_former_identifiers" ADD CONSTRAINT "work_item_former_identifiers_work_item_id_work_items_id_fk" FOREIGN KEY ("work_item_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_item_former_identifiers_workspace_id_key_number_index" ON "work_item_former_identifiers" USING btree ("workspace_id","key","number");--> statement-breakpoint
-- Earlier moves between areas, from the activity (ADR 0114). Both ends of a move count: the key of
-- the area moved to may have changed since. Identifiers a work item still has are left out.
INSERT INTO "work_item_former_identifiers" ("workspace_id", "work_item_id", "key", "number", "created_at")
SELECT e."workspace_id", e."work_item_id", split_part(v."identifier", '-', 1),
  split_part(v."identifier", '-', 2)::integer, max(e."touched_at")
FROM "activity_entries" e
INNER JOIN "work_items" w ON w."id" = e."work_item_id"
INNER JOIN "areas" a ON a."id" = w."area_id"
CROSS JOIN LATERAL (VALUES (e."from_value" ->> 'identifier'), (e."to_value" ->> 'identifier')) AS v("identifier")
WHERE e."kind" = 'change' AND e."field" = 'area'
  AND v."identifier" ~ '^[A-Z][A-Z0-9]{1,4}-[1-9][0-9]{0,8}$'
  AND v."identifier" <> a."key" || '-' || w."number"
GROUP BY e."workspace_id", e."work_item_id", v."identifier";
