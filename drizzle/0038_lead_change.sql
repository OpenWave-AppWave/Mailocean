CREATE TABLE "lead_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"actor_id" text,
	"origin_kind" text,
	"origin_id" uuid,
	"origin_name" text,
	"field" text NOT NULL,
	"from_value" integer,
	"to_value" integer,
	"from_owner_id" text,
	"to_owner_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "lead_change_origin_check" CHECK (num_nulls("lead_change"."origin_kind", "lead_change"."origin_id", "lead_change"."origin_name") = 3 or (num_nulls("lead_change"."origin_kind", "lead_change"."origin_id", "lead_change"."origin_name") = 0 and "lead_change"."origin_kind" in ('api_key', 'connection', 'mcp'))),
	CONSTRAINT "lead_change_field_check" CHECK ("lead_change"."field" in ('value', 'owner'))
);
--> statement-breakpoint
ALTER TABLE "lead_change" ADD CONSTRAINT "lead_change_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_change" ADD CONSTRAINT "lead_change_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_change" ADD CONSTRAINT "lead_change_from_owner_id_user_id_fk" FOREIGN KEY ("from_owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_change" ADD CONSTRAINT "lead_change_to_owner_id_user_id_fk" FOREIGN KEY ("to_owner_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_change_contact_idx" ON "lead_change" USING btree ("contact_id","created_at");