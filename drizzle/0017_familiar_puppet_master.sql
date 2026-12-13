ALTER TABLE "hubspot_link" DROP CONSTRAINT "hubspot_link_contact_id_contact_id_fk";
--> statement-breakpoint
ALTER TABLE "hubspot_link" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "integration" ADD COLUMN "sync_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "hubspot_link" ADD CONSTRAINT "hubspot_link_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE set null ON UPDATE no action;