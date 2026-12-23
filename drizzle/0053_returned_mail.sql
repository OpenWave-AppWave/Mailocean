ALTER TABLE "account_event" DROP CONSTRAINT "account_event_type_check";--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "return_email" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "imap_host" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "imap_port" integer;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "imap_username" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "imap_password" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "imap_uid_validity" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "imap_last_uid" bigint;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "returns_since" timestamp;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "returns_chosen_by_id" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "returns_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "returns_error" text;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "auto_pause" jsonb;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "guard_since" timestamp;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD COLUMN "complaints_told_at" timestamp;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "bounce" text;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "bounced_at" timestamp;--> statement-breakpoint
ALTER TABLE "outgoing_mail" ADD COLUMN "complained_at" timestamp;--> statement-breakpoint
ALTER TABLE "brand_sender" ADD CONSTRAINT "brand_sender_returns_chosen_by_id_user_id_fk" FOREIGN KEY ("returns_chosen_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_event" ADD CONSTRAINT "account_event_type_check" CHECK ("account_event"."type" in ('member_created', 'invite_created', 'invite_accepted', 'invite_revoked', 'integrations_to_check', 'temporary_password_set', 'member_deactivated', 'member_reactivated', 'api_key_created', 'api_key_revoked', 'api_key_saved', 'api_key_removed', 'ai_model_changed', 'password_reset_requested', 'password_reset', 'smtp_saved', 'smtp_removed', 'smtp_unconfirmed', 'smtp_confirmed', 'temporary_password_ended', 'accounts_to_check', 'password_changed', 'mailbox_added', 'mailbox_credentials_changed', 'mailbox_removed', 'domain_added', 'dmarc_report_changed', 'brand_removed', 'brand_sender_saved', 'brand_sender_removed', 'brand_domains_changed', 'brand_returns_changed', 'connection_code_created', 'connection_opened', 'connection_changed', 'connection_closed', 'assistant_connected', 'assistant_disconnected', 'hubspot_settings_saved'));--> statement-breakpoint
ALTER TABLE "brand_sender" ADD CONSTRAINT "brand_sender_returns_check" CHECK (num_nonnulls("brand_sender"."imap_host", "brand_sender"."imap_port", "brand_sender"."imap_username", "brand_sender"."imap_password", "brand_sender"."returns_since") in (0, 5));