CREATE TABLE "sequence_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"steps" jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_asset" ADD COLUMN "ai_description" text;--> statement-breakpoint
ALTER TABLE "product" ADD COLUMN "lead_magnet" text;--> statement-breakpoint
ALTER TABLE "product" ADD COLUMN "proof" text;--> statement-breakpoint
ALTER TABLE "sequence_template" ADD CONSTRAINT "sequence_template_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sequence_template_name_idx" ON "sequence_template" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "reply_mailbox_received_idx" ON "reply" USING btree ("mailbox_id","received_at");--> statement-breakpoint
CREATE INDEX "warmup_message_to_idx" ON "warmup_message" USING btree ("to_mailbox_id","sent_at");