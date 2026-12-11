ALTER TABLE "intakes" ADD COLUMN "ai_duplicate_mode" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "ai_classify" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "intakes" ADD COLUMN "ai_hints" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "labels" ADD COLUMN "description" text DEFAULT '' NOT NULL;