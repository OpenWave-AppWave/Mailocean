# Data model: 005

- campaign: status check ('draft','active','paused'); `launched_at` timestamp null; `unsubscribe_text` text null (null = default for the member's language at launch).
- mailbox: `next_send_at` timestamp null.
- campaign_contact: id uuid pk · campaign_id → campaign cascade · contact_id → contact cascade · mailbox_id → mailbox set null · status ('active','finished','stopped') · stop_reason text null ('unsubscribed','bounced','blocked','invalid','failed') · next_step int · next_send_at timestamp · thread_message_id text null · thread_subject text null · attempts int · enrolled_at · last_sent_at · unique (campaign_id, contact_id) · index (status, next_send_at).
- sent_message: id uuid pk · campaign_contact_id → campaign_contact cascade · campaign_id → campaign cascade · contact_id → contact cascade · mailbox_id → mailbox set null · step_id → campaign_step set null · variant_id → campaign_variant set null · step_index int · message_id text unique · in_reply_to text null · subject · body · status ('sent','failed') · error text null · sent_at · index (mailbox_id, sent_at), (contact_id), (campaign_id, sent_at).
