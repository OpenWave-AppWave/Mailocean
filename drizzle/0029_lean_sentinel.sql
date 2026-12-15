DROP INDEX "maps_search_running_idx";--> statement-breakpoint
CREATE INDEX "maps_search_member_idx" ON "maps_search" USING btree ("created_by_id","status");