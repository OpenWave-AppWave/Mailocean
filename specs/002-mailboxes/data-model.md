# Data Model: Mailboxes and Sending Domains

## sending_domain
| Field | Type | Rules |
|---|---|---|
| id | uuid PK | generated in app (AAD) |
| name | text unique | lower-case domain |
| dkimSelector | text | `mailocean` |
| dkimPublicKey | text | base64 SPKI DER |
| dkimPrivateKey | text | encrypted (`domain:<id>:dkim`) |
| dmarcReportEmail | text null | optional rua address |
| dnsCheck | jsonb null | latest result: spf, dkim, googleDkim, dmarc, blocklists |
| dnsCheckedAt | timestamp null | |
| createdById | text FK user | |
| createdAt | timestamp | |

## mailbox
| Field | Type | Rules |
|---|---|---|
| id | uuid PK | generated in app (AAD) |
| email | text unique | lower-case |
| displayName | text | 1..100 |
| domainId | uuid FK sending_domain | |
| provider | text | `gmail` \| `google_workspace` \| `generic` |
| smtpHost / imapHost | text | hostnames, ≤ 253 |
| smtpPort | int | 465 or 587 |
| imapPort | int | 993 or 143 |
| username | text | default email |
| password | text | encrypted (`mailbox:<id>:password`) |
| dailyLimit | int default 30 | 1..cap (500 gmail, 2000 otherwise) |
| minIntervalMinutes | int default 5 | 1..120 |
| signature | text null | ≤ 2000 |
| paused | boolean default false | |
| status | text default `ok` | `ok` \| `auth_failed` \| `connection_failed` (check constraint) |
| statusDetail | text null | error code of the last failure |
| checkedAt | timestamp null | |
| createdById | text FK user | |
| createdAt, updatedAt | timestamp | |

Usage today = count of messages sent today (feature 005); 0 until then.
