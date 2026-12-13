DROP INDEX "enrichment_run_running_idx";--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "personalization_confirmed_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "enrichment_run_running_idx" ON "enrichment_run" USING btree ("source") WHERE "enrichment_run"."status" = 'running';