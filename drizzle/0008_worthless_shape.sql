ALTER TABLE "mailbox" ALTER COLUMN "imap_last_uid" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "reply" ADD COLUMN "verified" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "suppression" ADD COLUMN "reply_id" uuid;--> statement-breakpoint
ALTER TABLE "suppression" ADD CONSTRAINT "suppression_reply_id_reply_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."reply"("id") ON DELETE set null ON UPDATE no action;