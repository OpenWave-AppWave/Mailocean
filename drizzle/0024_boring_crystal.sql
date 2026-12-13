CREATE TABLE "media_asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"alt" text,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"width" integer,
	"height" integer,
	"data" "bytea" NOT NULL,
	"created_by_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "media_asset_kind_check" CHECK ("media_asset"."kind" in ('image', 'pdf')),
	CONSTRAINT "media_asset_alt_check" CHECK ("media_asset"."kind" <> 'image' or "media_asset"."alt" is not null)
);
--> statement-breakpoint
CREATE TABLE "value_draft" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campaign_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"reply_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_by_id" text,
	"decided_at" timestamp,
	CONSTRAINT "value_draft_status_check" CHECK ("value_draft"."status" in ('pending', 'sent', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "value_body" text;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "value_image_id" uuid;--> statement-breakpoint
ALTER TABLE "campaign" ADD COLUMN "value_attachment_id" uuid;--> statement-breakpoint
ALTER TABLE "campaign_variant" ADD COLUMN "image_id" uuid;--> statement-breakpoint
ALTER TABLE "media_asset" ADD CONSTRAINT "media_asset_created_by_id_user_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "value_draft" ADD CONSTRAINT "value_draft_campaign_id_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "value_draft" ADD CONSTRAINT "value_draft_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "value_draft" ADD CONSTRAINT "value_draft_reply_id_reply_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."reply"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "value_draft" ADD CONSTRAINT "value_draft_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "value_draft_campaign_contact_idx" ON "value_draft" USING btree ("campaign_id","contact_id");--> statement-breakpoint
CREATE INDEX "value_draft_reply_idx" ON "value_draft" USING btree ("reply_id");--> statement-breakpoint
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_value_image_id_media_asset_id_fk" FOREIGN KEY ("value_image_id") REFERENCES "public"."media_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_value_attachment_id_media_asset_id_fk" FOREIGN KEY ("value_attachment_id") REFERENCES "public"."media_asset"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_variant" ADD CONSTRAINT "campaign_variant_image_id_media_asset_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media_asset"("id") ON DELETE restrict ON UPDATE no action;