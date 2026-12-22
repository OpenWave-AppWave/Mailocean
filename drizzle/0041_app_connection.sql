CREATE TABLE "app_connection" (
	"id" uuid PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"base_url" text NOT NULL,
	"state" text NOT NULL,
	"secret_out" text,
	"secret_in" text,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"activated_at" timestamp,
	"closed_at" timestamp,
	"last_success_at" timestamp,
	"last_error" text,
	"last_error_at" timestamp,
	CONSTRAINT "app_connection_state_check" CHECK ("app_connection"."state" in ('pending', 'active', 'closed')),
	CONSTRAINT "app_connection_secrets_check" CHECK (case "app_connection"."state" when 'active' then "app_connection"."secret_out" is not null and "app_connection"."secret_in" is not null when 'closed' then "app_connection"."secret_out" is null and "app_connection"."secret_in" is null else true end)
);
--> statement-breakpoint
CREATE TABLE "connection_code" (
	"hash" text PRIMARY KEY NOT NULL,
	"app" text NOT NULL,
	"created_by_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "app_connection" ADD CONSTRAINT "app_connection_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_code" ADD CONSTRAINT "connection_code_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_connection_active_idx" ON "app_connection" USING btree ("app") WHERE "app_connection"."state" = 'active';--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'hubspot_settings_saved'));