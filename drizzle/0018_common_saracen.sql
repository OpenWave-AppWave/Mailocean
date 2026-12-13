CREATE TABLE "maps_search" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by_id" text,
	"input" jsonb NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"apify_run_id" text,
	"dataset_id" text,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_usd" double precision NOT NULL,
	"cost_usd" double precision,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "maps_search" ADD CONSTRAINT "maps_search_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "maps_search_created_idx" ON "maps_search" USING btree ("created_at");