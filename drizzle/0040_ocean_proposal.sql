CREATE TABLE "ocean_proposal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_id" text NOT NULL,
	"source_name" text NOT NULL,
	"kind" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"subject_version" text,
	"params" jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"decided_by_id" text,
	"decided_at" timestamp,
	"error_code" text,
	CONSTRAINT "ocean_proposal_state_check" CHECK ("ocean_proposal"."state" in ('pending', 'approved', 'rejected', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "ocean_proposal" ADD CONSTRAINT "ocean_proposal_decided_by_id_user_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ocean_proposal_pending_idx" ON "ocean_proposal" USING btree ("created_at") WHERE "ocean_proposal"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "ocean_proposal_subject_idx" ON "ocean_proposal" USING btree ("subject_id");