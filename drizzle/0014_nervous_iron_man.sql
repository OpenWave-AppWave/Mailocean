CREATE TABLE "enrichment" (
	"contact_id" uuid NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"target" text,
	"data" jsonb,
	"error" text,
	"run_id" uuid,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "enrichment_contact_id_source_pk" PRIMARY KEY("contact_id","source")
);
--> statement-breakpoint
CREATE TABLE "enrichment_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"apify_run_id" text NOT NULL,
	"dataset_id" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"cost_usd" double precision,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "personalization" (
	"campaign_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"line" text,
	"set_by" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "personalization_campaign_id_contact_id_pk" PRIMARY KEY("campaign_id","contact_id"),
	CONSTRAINT "personalization_status_check" CHECK ("personalization"."status" in ('pending', 'ready', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "personalization_prompt" text;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "personalization_sources" text[] DEFAULT '{website}' NOT NULL;--> statement-breakpoint
ALTER TABLE "enrichment" ADD CONSTRAINT "enrichment_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrichment" ADD CONSTRAINT "enrichment_run_id_enrichment_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."enrichment_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personalization" ADD CONSTRAINT "personalization_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personalization" ADD CONSTRAINT "personalization_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrichment_queued_idx" ON "enrichment" USING btree ("source","fetched_at") WHERE "enrichment"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "enrichment_fetched_idx" ON "enrichment" USING btree ("fetched_at");--> statement-breakpoint
CREATE INDEX "enrichment_run_running_idx" ON "enrichment_run" USING btree ("source") WHERE "enrichment_run"."status" = 'running';--> statement-breakpoint
CREATE INDEX "personalization_pending_idx" ON "personalization" USING btree ("updated_at") WHERE "personalization"."status" = 'pending';