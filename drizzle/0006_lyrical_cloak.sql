CREATE TABLE "unsubscribe_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "sent_message_step_once_idx";--> statement-breakpoint
ALTER TABLE "unsubscribe_link" ADD CONSTRAINT "unsubscribe_link_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "unsubscribe_link_contact_email_idx" ON "unsubscribe_link" USING btree ("contact_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "sent_message_step_once_idx" ON "sent_message" USING btree ("campaign_contact_id","step_index") WHERE "sent_message"."status" <> 'failed';