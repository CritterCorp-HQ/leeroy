ALTER TABLE "github_connections" ADD COLUMN "ai_duplicate_mode" text;--> statement-breakpoint
ALTER TABLE "github_connections" ADD COLUMN "ai_classify" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "github_connections" ADD COLUMN "ai_hints" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "github_issues" ADD COLUMN "ai_pending" boolean DEFAULT false NOT NULL;