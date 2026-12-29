CREATE TABLE "api_token_pictures" (
	"token_id" uuid PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "activity_entries" ADD COLUMN "identity_name" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "identity_name" text;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "identity_icon" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "identity_name" text;--> statement-breakpoint
ALTER TABLE "api_token_pictures" ADD CONSTRAINT "api_token_pictures_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE cascade ON UPDATE no action;