ALTER TABLE "contact" ALTER COLUMN "created_by_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "contact_note" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "contact_note" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "contact_note" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "lead_event" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "lead_event" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "lead_event" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "lead_task" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "lead_task" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "lead_task" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "suppression" ADD COLUMN "origin_kind" text;--> statement-breakpoint
ALTER TABLE "suppression" ADD COLUMN "origin_id" uuid;--> statement-breakpoint
ALTER TABLE "suppression" ADD COLUMN "origin_name" text;--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_origin_check" CHECK (num_nulls("contact"."origin_kind", "contact"."origin_id", "contact"."origin_name") = 3 or (num_nulls("contact"."origin_kind", "contact"."origin_id", "contact"."origin_name") = 0 and "contact"."origin_kind" in ('api_key', 'connection', 'mcp')));--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_author_check" CHECK ("contact"."created_by_id" is not null or "contact"."origin_kind" is not null);--> statement-breakpoint
ALTER TABLE "contact_note" ADD CONSTRAINT "contact_note_origin_check" CHECK (num_nulls("contact_note"."origin_kind", "contact_note"."origin_id", "contact_note"."origin_name") = 3 or (num_nulls("contact_note"."origin_kind", "contact_note"."origin_id", "contact_note"."origin_name") = 0 and "contact_note"."origin_kind" in ('api_key', 'connection', 'mcp')));--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_origin_check" CHECK (num_nulls("lead_event"."origin_kind", "lead_event"."origin_id", "lead_event"."origin_name") = 3 or (num_nulls("lead_event"."origin_kind", "lead_event"."origin_id", "lead_event"."origin_name") = 0 and "lead_event"."origin_kind" in ('api_key', 'connection', 'mcp')));--> statement-breakpoint
ALTER TABLE "lead_task" ADD CONSTRAINT "lead_task_origin_check" CHECK (num_nulls("lead_task"."origin_kind", "lead_task"."origin_id", "lead_task"."origin_name") = 3 or (num_nulls("lead_task"."origin_kind", "lead_task"."origin_id", "lead_task"."origin_name") = 0 and "lead_task"."origin_kind" in ('api_key', 'connection', 'mcp')));--> statement-breakpoint
ALTER TABLE "suppression" ADD CONSTRAINT "suppression_origin_check" CHECK (num_nulls("suppression"."origin_kind", "suppression"."origin_id", "suppression"."origin_name") = 3 or (num_nulls("suppression"."origin_kind", "suppression"."origin_id", "suppression"."origin_name") = 0 and "suppression"."origin_kind" in ('api_key', 'connection', 'mcp')));