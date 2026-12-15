CREATE TABLE "dmarc_report" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"domain_id" uuid NOT NULL,
	"org_name" text NOT NULL,
	"report_id" text NOT NULL,
	"begin_at" timestamp NOT NULL,
	"end_at" timestamp NOT NULL,
	"rows" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_secret" DROP CONSTRAINT "app_secret_name_check";--> statement-breakpoint
ALTER TABLE "app_setting" DROP CONSTRAINT "app_setting_name_check";--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "auto_pause" jsonb;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "guard_since" timestamp;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "verification" text;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "verified_at" timestamp;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "auto_pause" jsonb;--> statement-breakpoint
ALTER TABLE "mailbox" ADD COLUMN "guard_since" timestamp;--> statement-breakpoint
ALTER TABLE "dmarc_report" ADD CONSTRAINT "dmarc_report_domain_id_sending_domain_id_fk" FOREIGN KEY ("domain_id") REFERENCES "public"."sending_domain"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dmarc_report_unique_idx" ON "dmarc_report" USING btree ("domain_id","org_name","report_id");--> statement-breakpoint
CREATE INDEX "dmarc_report_domain_idx" ON "dmarc_report" USING btree ("domain_id","end_at");--> statement-breakpoint
ALTER TABLE "app_secret" ADD CONSTRAINT "app_secret_name_check" CHECK ("app_secret"."name" in ('openai', 'apify', 'apollo', 'hubspot', 'spamhaus', 'microsoft_client_id', 'microsoft_client_secret', 'millionverifier'));--> statement-breakpoint
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_name_check" CHECK ("app_setting"."name" in ('openai_model', 'env_imported', 'system_smtp', 'verifier_error'));--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_verification_check" CHECK ("contact"."verification" is null or "contact"."verification" in ('ok', 'catch_all', 'unknown', 'invalid', 'disposable'));