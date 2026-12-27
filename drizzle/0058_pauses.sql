ALTER TABLE "campaign" ADD COLUMN "paused_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "paused_at" timestamp;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "paused_at" timestamp;