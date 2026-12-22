CREATE TABLE "erased_address" (
	"hash" text PRIMARY KEY NOT NULL,
	"unsubscribed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "unsubscribe_link" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "unsubscribe_link" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "unsubscribe_link" ADD COLUMN "email_hash" text;--> statement-breakpoint
ALTER TABLE "unsubscribe_link" ADD CONSTRAINT "unsubscribe_link_target_check" CHECK (("unsubscribe_link"."contact_id" is not null and "unsubscribe_link"."email" is not null and "unsubscribe_link"."email_hash" is null) or ("unsubscribe_link"."contact_id" is null and "unsubscribe_link"."email" is null and "unsubscribe_link"."email_hash" is not null));