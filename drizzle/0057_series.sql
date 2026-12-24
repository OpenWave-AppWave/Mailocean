CREATE TABLE "series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"list_id" uuid,
	"event" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"activated_at" timestamp,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "series_trigger_check" CHECK (("series"."trigger" = 'subscribed') = ("series"."list_id" is not null) and ("series"."trigger" = 'event') = ("series"."event" is not null))
);
--> statement-breakpoint
CREATE TABLE "series_run" (
	"series_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"next_position" smallint DEFAULT 0 NOT NULL,
	"next_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "series_run_series_id_contact_id_pk" PRIMARY KEY("series_id","contact_id")
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "position" smallint;--> statement-breakpoint
ALTER TABLE "newsletter" ADD COLUMN "delay_minutes" integer;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_list_id_mailing_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."mailing_list"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_run" ADD CONSTRAINT "series_run_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_run" ADD CONSTRAINT "series_run_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "series_brand_idx" ON "series" USING btree ("brand_id");--> statement-breakpoint
CREATE INDEX "series_list_idx" ON "series" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "series_run_contact_idx" ON "series_run" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "series_run_due_idx" ON "series_run" USING btree ("next_at") WHERE "series_run"."status" = 'active';--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "newsletter_series_idx" ON "newsletter" USING btree ("series_id","position");--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'brand_removed', 'brand_sender_saved', 'brand_sender_removed', 'brand_domains_changed', 'brand_returns_changed', 'mailing_list_removed', 'newsletter_started', 'newsletter_stopped', 'series_started', 'series_paused', 'brand_stopped', 'brand_resumed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'assistant_connected', 'assistant_disconnected', 'hubspot_settings_saved'));--> statement-breakpoint
ALTER TABLE "newsletter" ADD CONSTRAINT "newsletter_series_check" CHECK (num_nonnulls("newsletter"."series_id", "newsletter"."position", "newsletter"."delay_minutes") in (0, 3) and "newsletter"."position" between 0 and 9 and "newsletter"."delay_minutes" between 0 and 129600);