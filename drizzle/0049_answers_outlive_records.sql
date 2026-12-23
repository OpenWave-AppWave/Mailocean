CREATE TABLE "gone_message" (
	"message_id" text PRIMARY KEY NOT NULL,
	"email_hash" text NOT NULL,
	"mailbox_id" uuid,
	"sent_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "external_ref" ADD COLUMN "former_ids" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "member_message" ADD COLUMN "mailbox_email" text;--> statement-breakpoint
ALTER TABLE "sent_message" ADD COLUMN "to_email" text;--> statement-breakpoint
ALTER TABLE "sent_message" ADD COLUMN "mailbox_email" text;--> statement-breakpoint
ALTER TABLE "gone_message" ADD CONSTRAINT "gone_message_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gone_message_mailbox_idx" ON "gone_message" USING btree ("mailbox_id","sent_at");