ALTER TABLE "mailbox" ADD COLUMN "down_since" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "up_since" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "replies_read_at" timestamp;