CREATE TABLE "campaign_contact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"mailbox_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"stop_reason" text,
	"next_step" integer DEFAULT 0 NOT NULL,
	"next_send_at" timestamp DEFAULT now() NOT NULL,
	"thread_message_id" text,
	"thread_subject" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"enrolled_at" timestamp DEFAULT now() NOT NULL,
	"last_sent_at" timestamp,
	CONSTRAINT "campaign_contact_status_check" CHECK ("campaign_contact"."status" in ('active', 'finished', 'stopped'))
);
--> statement-breakpoint
CREATE TABLE "sent_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_contact_id" uuid NOT NULL,
	"campaign_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"mailbox_id" uuid,
	"step_id" uuid,
	"variant_id" uuid,
	"step_index" integer NOT NULL,
	"message_id" text NOT NULL,
	"in_reply_to" text,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"sent_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sent_message_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
ALTER TABLE "campaign" DROP CONSTRAINT "campaign_status_check";--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "launched_at" timestamp;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "unsubscribe_text" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "next_send_at" timestamp;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD CONSTRAINT "campaign_contact_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD CONSTRAINT "campaign_contact_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_contact" ADD CONSTRAINT "campaign_contact_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_message" ADD CONSTRAINT "sent_message_campaign_contact_id_campaign_contact_id_fk" FOREIGN KEY ("campaign_contact_id") REFERENCES "public"."campaign_contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_message" ADD CONSTRAINT "sent_message_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_message" ADD CONSTRAINT "sent_message_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_message" ADD CONSTRAINT "sent_message_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_message" ADD CONSTRAINT "sent_message_step_id_campaign_step_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."campaign_step"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_message" ADD CONSTRAINT "sent_message_variant_id_campaign_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."campaign_variant"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_contact_unique_idx" ON "campaign_contact" USING btree ("campaign_id","contact_id");--> statement-breakpoint
CREATE INDEX "campaign_contact_due_idx" ON "campaign_contact" USING btree ("status","next_send_at");--> statement-breakpoint
CREATE INDEX "campaign_contact_contact_idx" ON "campaign_contact" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "sent_message_mailbox_idx" ON "sent_message" USING btree ("mailbox_id","sent_at");--> statement-breakpoint
CREATE INDEX "sent_message_contact_idx" ON "sent_message" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "sent_message_campaign_idx" ON "sent_message" USING btree ("campaign_id","sent_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sent_message_step_once_idx" ON "sent_message" USING btree ("campaign_contact_id","step_index") WHERE "sent_message"."status" = 'sent';--> statement-breakpoint
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_status_check" CHECK ("campaign"."status" in ('draft', 'active', 'paused'));