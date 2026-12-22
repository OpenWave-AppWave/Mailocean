CREATE TABLE "mailbox_skipped" (
	"mailbox_id" uuid NOT NULL,
	"uid_validity" text NOT NULL,
	"uid" bigint NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_skipped_mailbox_id_uid_validity_uid_pk" PRIMARY KEY("mailbox_id","uid_validity","uid")
);
--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "replies_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox_skipped" ADD CONSTRAINT "mailbox_skipped_mailbox_id_mailbox_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailbox"("id") ON DELETE cascade ON UPDATE no action;