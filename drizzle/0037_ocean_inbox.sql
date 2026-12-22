CREATE TABLE "ocean_inbox" (
	"source_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" integer NOT NULL,
	"result" jsonb,
	"received_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ocean_inbox_source_id_event_id_pk" PRIMARY KEY("source_id","event_id")
);
--> statement-breakpoint
CREATE INDEX "ocean_inbox_received_idx" ON "ocean_inbox" USING btree ("received_at");