-- Codes live 15 minutes and are not bound to an address yet: they are made again.
DELETE FROM "connection_code";--> statement-breakpoint
ALTER TABLE "connection_code" ADD COLUMN "base_url" text NOT NULL;
