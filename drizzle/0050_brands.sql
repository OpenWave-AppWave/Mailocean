CREATE TABLE "brand" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"website" text,
	"logo_id" uuid,
	"look" jsonb NOT NULL,
	"locale" text NOT NULL,
	"company" text,
	"address" text,
	"privacy_url" text,
	"link_domains" text[] DEFAULT '{}' NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "brand_locale_check" CHECK ("brand"."locale" in ('pl', 'en'))
);
--> statement-breakpoint
CREATE TABLE "brand_sender" (
	"id" uuid PRIMARY KEY NOT NULL,
	"brand_id" uuid NOT NULL,
	"stream" text NOT NULL,
	"from_name" text NOT NULL,
	"from_email" text NOT NULL,
	"reply_to" text,
	"domain_id" uuid NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"status_detail" text,
	"checked_at" timestamp DEFAULT now() NOT NULL,
	"chosen_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "brand_sender_stream_check" CHECK ("brand_sender"."stream" in ('marketing', 'transactional')),
	CONSTRAINT "brand_sender_status_check" CHECK ("brand_sender"."status" in ('ok', 'auth_failed', 'connection_failed'))
);
--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_logo_id_media_asset_id_fk" FOREIGN KEY ("logo_id") REFERENCES "public"."media_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand" ADD CONSTRAINT "brand_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD CONSTRAINT "brand_sender_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD CONSTRAINT "brand_sender_domain_id_sending_domain_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."sending_domain"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD CONSTRAINT "brand_sender_chosen_by_id_user_id_fk" FOREIGN KEY ("chosen_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "brand_name_idx" ON "brand" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "brand_sender_stream_idx" ON "brand_sender" USING btree ("brand_id","stream");--> statement-breakpoint
CREATE INDEX "brand_sender_domain_idx" ON "brand_sender" USING btree ("domain_id");--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'brand_removed', 'brand_sender_saved', 'brand_sender_removed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'assistant_connected', 'assistant_disconnected', 'hubspot_settings_saved'));