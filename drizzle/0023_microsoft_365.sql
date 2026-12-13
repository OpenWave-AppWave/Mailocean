ALTER TABLE "app_secret" DROP CONSTRAINT "app_secret_name_check";--> statement-breakpoint
ALTER TABLE "mailbox" DROP CONSTRAINT "mailbox_provider_check";--> statement-breakpoint
ALTER TABLE "mailbox" ALTER COLUMN "password" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "oauth_refresh_token" text;--> statement-breakpoint
ALTER TABLE "app_secret" ADD CONSTRAINT "app_secret_name_check" CHECK ("app_secret"."name" in ('openai', 'apify', 'apollo', 'hubspot', 'spamhaus', 'microsoft_client_id', 'microsoft_client_secret'));--> statement-breakpoint
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_auth_check" CHECK (("mailbox"."provider" = 'microsoft' and "mailbox"."oauth_refresh_token" is not null and "mailbox"."password" is null) or ("mailbox"."provider" <> 'microsoft' and "mailbox"."password" is not null and "mailbox"."oauth_refresh_token" is null));--> statement-breakpoint
ALTER TABLE "mailbox" ADD CONSTRAINT "mailbox_provider_check" CHECK ("mailbox"."provider" in ('gmail', 'google_workspace', 'generic', 'microsoft'));