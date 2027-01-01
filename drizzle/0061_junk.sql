ALTER TABLE "reply" DROP CONSTRAINT "reply_kind_check";--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "junk_uid_validity" text;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "junk_last_uid" bigint;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "junk_read_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "junk_failed_since" timestamp;--> statement-breakpoint
ALTER TABLE "reply" ADD CONSTRAINT "reply_kind_check" CHECK ("reply"."kind" in ('reply', 'auto_reply', 'bounce', 'junk'));