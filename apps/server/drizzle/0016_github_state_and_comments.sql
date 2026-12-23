CREATE TABLE "github_comments" (
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"github_id" text NOT NULL,
	CONSTRAINT "github_comments_issue_id_github_id_pk" PRIMARY KEY("issue_id","github_id")
);
--> statement-breakpoint
ALTER TABLE "github_connections" ADD COLUMN "completed_status_id" uuid;--> statement-breakpoint
ALTER TABLE "github_connections" ADD COLUMN "cancelled_status_id" uuid;--> statement-breakpoint
ALTER TABLE "github_issues" ADD COLUMN "state_reason" text;--> statement-breakpoint
ALTER TABLE "github_issues" ADD COLUMN "synced_item_state" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_issues" ADD COLUMN "comments_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "github_comments" ADD CONSTRAINT "github_comments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_comments" ADD CONSTRAINT "github_comments_issue_id_github_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."github_issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_comments_workspace_id_index" ON "github_comments" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_completed_status_id_statuses_id_fk" FOREIGN KEY ("completed_status_id") REFERENCES "public"."statuses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_cancelled_status_id_statuses_id_fk" FOREIGN KEY ("cancelled_status_id") REFERENCES "public"."statuses"("id") ON DELETE set null ON UPDATE no action;