CREATE TABLE "segment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rules" jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- First, like the sender that runs meanwhile: it takes a message and then looks at its newsletter.
ALTER TABLE "outgoing_mail" ADD COLUMN "variant" text;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "subject_b" text;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "test_share" smallint;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "test_hours" smallint;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "winner" text;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "segment_id" uuid;--> statement-breakpoint
ALTER TABLE "segment" ADD CONSTRAINT "segment_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment" ADD CONSTRAINT "segment_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "segment_name_idx" ON "segment" USING btree ("brand_id",lower("name"));--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_segment_id_segment_id_fk" FOREIGN KEY ("segment_id") REFERENCES "public"."segment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_click_last_idx" ON "mail_click" USING btree ("last_at");--> statement-breakpoint
CREATE INDEX "newsletter_segment_idx" ON "newsletter" USING btree ("segment_id");--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_test_check" CHECK (num_nonnulls("newsletter"."subject_b", "newsletter"."test_share", "newsletter"."test_hours") in (0, 3) and "newsletter"."test_share" between 10 and 100 and "newsletter"."test_hours" between 1 and 72 and ("newsletter"."winner" is null or "newsletter"."subject_b" is not null));