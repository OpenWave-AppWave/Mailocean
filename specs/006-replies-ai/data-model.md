# Data model: 006

- mailbox: `imap_uid_validity` text null · `imap_last_uid` int null · `replies_checked_at` timestamp null.
- contact: `lead_status` text null check (new, in_progress, won, lost) · `lead_at` timestamp null.
- reply: id uuid pk · mailbox_id → mailbox set null · contact_id → contact cascade · campaign_id → campaign set null · campaign_contact_id → campaign_contact set null · sent_message_id → sent_message set null · message_id text · from_email · from_name · subject · body (≤ 20,000) · kind (reply, auto_reply, bounce) · category null (interested, meeting, question, not_now, not_interested, unsubscribe, wrong_person, other) · summary null · classified_at null · category_set_by text null (ai/member) · handled bool · received_at · created_at · unique (mailbox_id, message_id) · index (kind, handled, received_at), (contact_id).
