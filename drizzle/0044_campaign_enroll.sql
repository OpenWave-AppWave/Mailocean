ALTER TABLE "campaign_contact" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD COLUMN "basis_confirmed_by" text;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD COLUMN "basis_confirmed_at" timestamp;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD CONSTRAINT "campaign_contact_origin_check" CHECK (num_nulls("campaign_contact"."origin_kind", "campaign_contact"."origin_id", "campaign_contact"."origin_name") = 3 or (num_nulls("campaign_contact"."origin_kind", "campaign_contact"."origin_id", "campaign_contact"."origin_name") = 0 and "campaign_contact"."origin_kind" in ('api_key', 'connection', 'mcp')));