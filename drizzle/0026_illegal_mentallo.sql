ALTER TABLE "mailbox" ADD COLUMN "warmup_requested_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_checking_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_error" text;