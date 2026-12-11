CREATE TABLE "mailbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"domain_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"smtp_host" text NOT NULL,
	"smtp_port" integer NOT NULL,
	"imap_host" text NOT NULL,
	"imap_port" integer NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"daily_limit" integer DEFAULT 30 NOT NULL,
	"min_interval_minutes" integer DEFAULT 5 NOT NULL,
	"signature" text,
	"paused" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"status_detail" text,
	"checked_at" timestamp,
	"created_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_email_unique" UNIQUE("email"),
	CONSTRAINT "mailbox_provider_check" CHECK ("mailbox"."provider" in ('gmail', 'google_workspace', 'generic')),
	CONSTRAINT "mailbox_status_check" CHECK ("mailbox"."status" in ('ok', 'auth_failed', 'connection_failed')),
	CONSTRAINT "mailbox_limits_check" CHECK ("mailbox"."daily_limit" between 1 and 2000 and "mailbox"."min_interval_minutes" between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "sending_domain" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"dkim_selector" text NOT NULL,
	"dkim_public_key" text NOT NULL,
	"dkim_private_key" text NOT NULL,
	"dmarc_report_email" text,
	"dns_check" jsonb,
	"dns_checked_at" timestamp,
	"created_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sending_domain_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_domain_id_sending_domain_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."sending_domain"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sending_domain" ADD CONSTRAINT "sending_domain_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mailbox_domain_idx" ON "mailbox" USING btree ("domain_id");