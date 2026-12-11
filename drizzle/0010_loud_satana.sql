CREATE TABLE "member_message" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reply_id" uuid,
	"contact_id" uuid NOT NULL,
	"mailbox_id" uuid,
	"campaign_id" uuid,
	"sent_by_id" text,
	"message_id" text NOT NULL,
	"in_reply_to" text,
	"to_email" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"sent_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "member_message_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
ALTER TABLE "member_message" ADD CONSTRAINT "member_message_reply_id_reply_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."reply"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message" ADD CONSTRAINT "member_message_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message" ADD CONSTRAINT "member_message_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message" ADD CONSTRAINT "member_message_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message" ADD CONSTRAINT "member_message_sent_by_id_user_id_fk" FOREIGN KEY ("sent_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_message_mailbox_idx" ON "member_message" USING btree ("mailbox_id","sent_at");--> statement-breakpoint
CREATE INDEX "member_message_contact_idx" ON "member_message" USING btree ("contact_id");