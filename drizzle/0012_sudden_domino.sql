CREATE TABLE "contact_note" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"author_id" text,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"actor_id" text,
	"from_stage" text,
	"to_stage" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"assignee_id" text,
	"created_by_id" text,
	"title" text NOT NULL,
	"due_on" text NOT NULL,
	"done_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "lead_task_due_on_check" CHECK ("lead_task"."due_on" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);
--> statement-breakpoint
ALTER TABLE "contact" DROP CONSTRAINT "contact_lead_status_check";--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "lead_owner_id" text;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "lead_value" integer;--> statement-breakpoint
ALTER TABLE "contact_note" ADD CONSTRAINT "contact_note_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_note" ADD CONSTRAINT "contact_note_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_event" ADD CONSTRAINT "lead_event_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_task" ADD CONSTRAINT "lead_task_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_task" ADD CONSTRAINT "lead_task_assignee_id_user_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_task" ADD CONSTRAINT "lead_task_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_note_contact_idx" ON "contact_note" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "lead_event_contact_idx" ON "lead_event" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE INDEX "lead_task_open_idx" ON "lead_task" USING btree ("assignee_id","due_on") WHERE "lead_task"."done_at" is null;--> statement-breakpoint
CREATE INDEX "lead_task_contact_idx" ON "lead_task" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_lead_owner_id_user_id_fk" FOREIGN KEY ("lead_owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_lead_idx" ON "contact" USING btree ("lead_status") WHERE "contact"."lead_status" is not null;--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_lead_value_check" CHECK ("contact"."lead_value" is null or "contact"."lead_value" between 0 and 1000000000);--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_lead_status_check" CHECK ("contact"."lead_status" in ('new', 'in_progress', 'meeting', 'proposal', 'won', 'lost'));