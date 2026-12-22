-- The HubSpot integration is gone: its links, settings, saved key and worker schedule. Contacts, leads, stages and
-- values stay. The key's removal is written to the append-only history, like a removal in the panel.
DROP TABLE "hubspot_link";--> statement-breakpoint
DROP TABLE "integration";--> statement-breakpoint
WITH removed AS (DELETE FROM "app_secret" WHERE "name" = 'hubspot' RETURNING "last4")
INSERT INTO "account_event" ("type", "detail") SELECT 'api_key_removed', 'HubSpot ••••' || "last4" FROM removed;--> statement-breakpoint
ALTER TABLE "app_secret" DROP CONSTRAINT "app_secret_name_check";--> statement-breakpoint
ALTER TABLE "app_secret" ADD CONSTRAINT "app_secret_name_check" CHECK ("app_secret"."name" in ('openai', 'apify', 'apollo', 'spamhaus', 'microsoft_client_id', 'microsoft_client_secret', 'millionverifier'));--> statement-breakpoint
-- pg-boss keeps schedules in the database: without this it would queue a job nobody runs every five minutes.
DO $$ BEGIN
  IF to_regclass('pgboss.queue') IS NOT NULL THEN
    DELETE FROM pgboss.schedule WHERE name = 'hubspot-sync';
    PERFORM pgboss.delete_queue(name) FROM pgboss.queue WHERE name = 'hubspot-sync';
  END IF;
END $$;
