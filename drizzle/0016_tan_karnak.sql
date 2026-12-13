CREATE TABLE "hubspot_link" (
	"kind" text NOT NULL,
	"local_id" text NOT NULL,
	"contact_id" uuid NOT NULL,
	"hubspot_id" text NOT NULL,
	"local_hash" text,
	"remote_hash" text,
	"synced_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "hubspot_link_kind_local_id_pk" PRIMARY KEY("kind","local_id")
);
--> statement-breakpoint
CREATE TABLE "integration" (
	"id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cursors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"configured_by_id" text,
	"last_sync_at" timestamp,
	"last_error" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hubspot_link" ADD CONSTRAINT "hubspot_link_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration" ADD CONSTRAINT "integration_configured_by_id_user_id_fk" FOREIGN KEY ("configured_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hubspot_link_remote_idx" ON "hubspot_link" USING btree ("kind","hubspot_id");