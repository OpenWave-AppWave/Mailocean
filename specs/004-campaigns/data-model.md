# Data model: 004 Campaigns

## product
id uuid pk · name text (unique lower) · description text · url text null · benefits text null · created_by_id → user · created_at · updated_at

## campaign
id uuid pk · name text · product_id → product on delete set null · audience text null · status text check ('draft') default 'draft' · time_zone text default 'Europe/Warsaw' · send_days int[] default {1,2,3,4,5} (0 = Sunday) · window_start int (minutes, default 540) · window_end int (default 1020) · daily_new_limit int default 50 (1–1000) · business_days bool default false · stop_on_company_reply bool default false · created_by_id → user · created_at · updated_at

## campaign_list
campaign_id → campaign cascade · list_id → contact_list cascade · pk (campaign_id, list_id)

## campaign_mailbox
campaign_id → campaign cascade · mailbox_id → mailbox cascade · pk (campaign_id, mailbox_id)

## campaign_step
id uuid pk · campaign_id → campaign cascade · position int (0-based) · delay_days int (0–60) · unique (campaign_id, position) deferrable

## campaign_variant
id uuid pk · step_id → campaign_step cascade · position int · subject text · body text
