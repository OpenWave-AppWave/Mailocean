CREATE TABLE "mail_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"key" text,
	"values" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subject" text NOT NULL,
	"preheader" text DEFAULT '' NOT NULL,
	"doc" jsonb NOT NULL,
	"html" text NOT NULL,
	"text" text NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mail_template_kind_check" CHECK (("mail_template"."kind" = 'transactional' and "mail_template"."key" is not null) or ("mail_template"."kind" = 'marketing' and "mail_template"."key" is null))
);
--> statement-breakpoint
CREATE TABLE "mail_template_image" (
	"template_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	CONSTRAINT "mail_template_image_template_id_media_id_pk" PRIMARY KEY("template_id","media_id")
);
--> statement-breakpoint
ALTER TABLE "media_asset" ADD COLUMN "public_at" timestamp;--> statement-breakpoint
ALTER TABLE "mail_template" ADD CONSTRAINT "mail_template_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_template" ADD CONSTRAINT "mail_template_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_template_image" ADD CONSTRAINT "mail_template_image_template_id_mail_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."mail_template"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_template_image" ADD CONSTRAINT "mail_template_image_media_id_media_asset_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_template_name_idx" ON "mail_template" USING btree ("brand_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "mail_template_key_idx" ON "mail_template" USING btree ("brand_id","key");--> statement-breakpoint
CREATE INDEX "mail_template_image_media_idx" ON "mail_template_image" USING btree ("media_id");