CREATE TABLE "warmup_message" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_mailbox_id" uuid NOT NULL,
	"to_mailbox_id" uuid NOT NULL,
	"parent_id" uuid,
	"message_id" text NOT NULL,
	"subject" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"placement" text,
	"sent_at" timestamp DEFAULT now() NOT NULL,
	"checked_at" timestamp,
	CONSTRAINT "warmup_message_message_id_unique" UNIQUE("message_id")
);
--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_started_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_daily_max" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_reply_rate" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "warmup_next_at" timestamp;--> statement-breakpoint
ALTER TABLE "warmup_message" ADD CONSTRAINT "warmup_message_from_mailbox_id_mailbox_id_fk" FOREIGN KEY ("from_mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warmup_message" ADD CONSTRAINT "warmup_message_to_mailbox_id_mailbox_id_fk" FOREIGN KEY ("to_mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warmup_message" ADD CONSTRAINT "warmup_message_parent_id_warmup_message_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."warmup_message"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "warmup_message_from_idx" ON "warmup_message" USING btree ("from_mailbox_id","sent_at");--> statement-breakpoint
CREATE INDEX "warmup_message_pending_idx" ON "warmup_message" USING btree ("to_mailbox_id","sent_at") WHERE "warmup_message"."placement" is null and "warmup_message"."status" = 'sent';