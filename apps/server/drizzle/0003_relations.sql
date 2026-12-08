CREATE TYPE "public"."work_item_relation_kind" AS ENUM('blocks', 'relates_to', 'duplicate_of');--> statement-breakpoint
CREATE TABLE "work_item_relations" (
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"kind" "work_item_relation_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_item_relations_source_id_target_id_pk" PRIMARY KEY("source_id","target_id")
);
--> statement-breakpoint
ALTER TABLE "work_items" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "work_item_relations" ADD CONSTRAINT "work_item_relations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_relations" ADD CONSTRAINT "work_item_relations_source_id_work_items_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_relations" ADD CONSTRAINT "work_item_relations_target_id_work_items_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."work_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "work_item_relations_pair" ON "work_item_relations" USING btree (least("source_id", "target_id"),greatest("source_id", "target_id"));--> statement-breakpoint
CREATE INDEX "work_item_relations_target_id_index" ON "work_item_relations" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "work_item_relations_workspace_id_index" ON "work_item_relations" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_parent_id_work_items_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."work_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "work_items_parent_id_index" ON "work_items" USING btree ("parent_id");