CREATE TABLE "outgoing_mail" (
	"id" uuid PRIMARY KEY NOT NULL,
	"brand_id" uuid NOT NULL,
	"sender_id" uuid,
	"template_id" uuid,
	"key_id" uuid,
	"to_email" text,
	"payload" text,
	"message_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"attempted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "outgoing_mail_message_id_unique" UNIQUE("message_id"),
	CONSTRAINT "outgoing_mail_payload_check" CHECK (("outgoing_mail"."payload" is not null) = ("outgoing_mail"."status" in ('queued', 'sending')))
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "api_key" DROP CONSTRAINT "api_key_kind_check";--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "brand_id" uuid;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "per_minute" integer DEFAULT 40 NOT NULL;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "daily_limit" integer DEFAULT 2000 NOT NULL;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_sender_id_brand_sender_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."brand_sender"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_template_id_mail_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."mail_template"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD CONSTRAINT "outgoing_mail_key_id_api_key_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outgoing_mail_due_idx" ON "outgoing_mail" USING btree ("sender_id","next_attempt_at") WHERE "outgoing_mail"."status" = 'queued';--> statement-breakpoint
CREATE INDEX "outgoing_mail_attempted_idx" ON "outgoing_mail" USING btree ("sender_id","attempted_at");--> statement-breakpoint
CREATE INDEX "outgoing_mail_key_idx" ON "outgoing_mail" USING btree ("key_id","created_at");--> statement-breakpoint
CREATE INDEX "outgoing_mail_brand_idx" ON "outgoing_mail" USING btree ("brand_id","created_at");--> statement-breakpoint
CREATE INDEX "outgoing_mail_created_idx" ON "outgoing_mail" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "outgoing_mail_to_idx" ON "outgoing_mail" USING btree ("to_email");--> statement-breakpoint
CREATE INDEX "outgoing_mail_template_idx" ON "outgoing_mail" USING btree ("template_id");--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'brand_removed', 'brand_sender_saved', 'brand_sender_removed', 'brand_domains_changed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'assistant_connected', 'assistant_disconnected', 'hubspot_settings_saved'));--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_brand_check" CHECK (("api_key"."scopes" = '{mail:send}') = ("api_key"."brand_id" is not null));--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_kind_check" CHECK (("api_key"."scopes" @> '{mcp}' and "api_key"."scopes" <@ '{mcp,write}') or ("api_key"."scopes" @> '{read}' and "api_key"."scopes" <@ '{read,pii:read,replies:read,write}') or "api_key"."scopes" = '{mail:send}');--> statement-breakpoint
ALTER TABLE "brand_sender" ADD CONSTRAINT "brand_sender_limits_check" CHECK ("brand_sender"."per_minute" between 1 and 600 and "brand_sender"."daily_limit" between 1 and 100000);