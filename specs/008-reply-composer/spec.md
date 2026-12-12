# Feature Specification: 008 Replying from MailOcean

**Feature branch**: `feature/008-reply-composer`
**Status**: Implemented, PR open

## Goal

A member answers a contact's reply without leaving MailOcean. The answer goes out from the mailbox that received the reply, in the same thread, so the conversation stays in one place in MailOcean and in the contact's mail client.

## User stories

1. **Reply in the thread (P1)**: in the conversation view a member writes plain text and sends it. The message goes from the mailbox that received the reply to the address that wrote. It carries "Re: <subject>", In-Reply-To and References, the mailbox signature, and a DKIM signature when the domain is verified. A copy is filed in Sent. The conversation then shows it as "Us · <member name>".
2. **AI draft (P2)**: "Draft with AI" fills the composer with a short answer in the language of the reply, based on the reply, its category and the product of the campaign. The member edits it before sending; nothing is sent automatically.
3. **Follow-up replies (P1)**: when the contact answers our hand-written message, the reply is matched to the thread like any campaign reply (verified, since it quotes our Message-ID).

## Requirements

- FR-801 Only real replies (not auto-replies or bounce reports) can be answered.
- FR-802 Sending is refused when the recipient's address or domain is on the blocklist, or when the mailbox is not working (status not "ok"). Pausing a mailbox and its daily limit stop campaigns only. Hand-written replies are still sent, but they count towards the daily limit, so campaigns slow down.
- FR-803 A double click or a retried request never sends twice: the browser generates the message id once per draft, and the server reserves it before the SMTP call.
- FR-804 Body: plain text, 1–10,000 characters, passed through `toStorable`. The subject comes from the reply and goes through `toSubjectLine`.
- FR-805 After a successful send the reply is marked handled, and a lead with status "new" moves to "in progress".
- FR-806 A failed send shows the reason (mailbox login, refused recipient, temporary error), and the text stays in the composer.
- FR-807 The sent text appears in the conversation, and in the contact's history with the member's name.

## Security

- SR-801 `requireMember` on every action. The reply id and message id are validated as UUIDs, the body with zod.
- SR-802 The recipient is the reply's stored `from_email`; the browser cannot choose it, and Reply-To is ignored. Headers are built by nodemailer from sanitised values (`toSubjectLine`, `toDisplayName`).
- SR-803 Rate limits: sending 20 per minute per member; AI drafts 30 per hour per member.
- SR-804 The AI request contains the new text of the reply, the category, the campaign's product and the step template. Quotes are cut; email addresses, links and phone numbers are masked (`textForAi`). The contact's sign-off may remain. `store: false`. Drafts with links, domains or addresses are rejected.
- SR-805 Logs record ids and error codes only.

## Clarifications

### Session 2026-12-11 (decided while owner away, recommended options)

- Q: Who receives the answer? → A: the address that wrote the reply (Reply-To ignored, so a spoofed header cannot redirect mail).
- Q: Unsubscribe link in hand-written replies? → A: no. It is a 1:1 conversation the contact started; the blocklist check still applies.
- Q: Daily limit and pause? → A: hand-written replies count towards the limit but are not blocked by it or by pause; a broken mailbox cannot send.
- Q: Attachments, HTML, CC? → A: not in this version.
- Q: AI draft language? → A: the language of the reply.

## Out of scope

Attachments, HTML formatting, CC/BCC, scheduling a reply, writing to a contact who has not replied.
