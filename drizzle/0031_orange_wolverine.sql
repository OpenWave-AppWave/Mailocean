CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
DROP INDEX "contact_created_at_idx";--> statement-breakpoint
CREATE INDEX "contact_added_idx" ON "contact" USING btree ("created_at" DESC NULLS LAST,"email");--> statement-breakpoint
CREATE INDEX "contact_email_trgm_idx" ON "contact" USING gin ("email" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "contact_first_name_trgm_idx" ON "contact" USING gin ("first_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "contact_last_name_trgm_idx" ON "contact" USING gin ("last_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "contact_company_trgm_idx" ON "contact" USING gin ("company" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "contact_title_trgm_idx" ON "contact" USING gin ("title" gin_trgm_ops);