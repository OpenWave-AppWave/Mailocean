CREATE TABLE "reply" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mailbox_id" uuid,
	"contact_id" uuid NOT NULL,
	"campaign_id" uuid,
	"campaign_contact_id" uuid,
	"sent_message_id" uuid,
	"message_id" text NOT NULL,
	"from_email" text NOT NULL,
	"from_name" text,
	"subject" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"category" text,
	"summary" text,
	"category_set_by" text,
	"classified_at" timestamp,
	"classify_attempts" integer DEFAULT 0 NOT NULL,
	"handled" boolean DEFAULT false NOT NULL,
	"received_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "reply_kind_check" CHECK ("reply"."kind" in ('reply', 'auto_reply', 'bounce'))
);
--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "lead_status" text;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "lead_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "imap_uid_validity" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "imap_last_uid" integer;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "replies_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_campaign_contact_id_campaign_contact_id_fk" FOREIGN KEY ("campaign_contact_id") REFERENCES "public"."campaign_contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_sent_message_id_sent_message_id_fk" FOREIGN KEY ("sent_message_id") REFERENCES "public"."sent_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reply_mailbox_message_idx" ON "reply" USING btree ("mailbox_id","message_id");--> statement-breakpoint
CREATE INDEX "reply_inbox_idx" ON "reply" USING btree ("kind","handled","received_at");--> statement-breakpoint
CREATE INDEX "reply_contact_idx" ON "reply" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_lead_status_check" CHECK ("contact"."lead_status" in ('new', 'in_progress', 'won', 'lost'));