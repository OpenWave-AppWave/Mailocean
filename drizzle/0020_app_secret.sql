CREATE TABLE "app_secret" (
	"name" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"last4" text NOT NULL,
	"updated_by_id" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "app_secret_name_check" CHECK ("app_secret"."name" in ('openai', 'apify', 'apollo', 'hubspot', 'spamhaus'))
);
--> statement-breakpoint
ALTER TABLE "app_secret" ADD CONSTRAINT "app_secret_updated_by_id_user_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;