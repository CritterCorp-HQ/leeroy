ALTER TABLE "api_tokens" DROP CONSTRAINT "api_tokens_workspace_id_workspaces_id_fk";
--> statement-breakpoint
DROP INDEX "api_tokens_workspace_id_index";--> statement-breakpoint
ALTER TABLE "api_tokens" DROP COLUMN "workspace_id";--> statement-breakpoint
ALTER TABLE "api_tokens" DROP COLUMN "claims";--> statement-breakpoint
ALTER TABLE "api_tokens" DROP COLUMN "all_areas";