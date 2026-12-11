# Data model: 003 Contacts

## contact_list
| column | type | notes |
|---|---|---|
| id | uuid pk default random | |
| name | text not null | unique on `lower(name)` |
| created_by_id | text → user | |
| created_at | timestamp | |

## contact
| column | type | notes |
|---|---|---|
| id | uuid pk default random | |
| email | text not null unique | normalised lower case |
| first_name, last_name, company, title, website, phone | text null | ≤ 500 chars |
| custom_fields | jsonb not null default `{}` | `Record<string, string>`, keys `^[a-z0-9_]{1,40}$`, ≤ 30 |
| email_status | text not null default `valid` | check in (`valid`, `invalid`) |
| import_id | uuid → contact_import, on delete set null | first import that created it; null = added by hand |
| created_by_id | text → user | |
| created_at, updated_at | timestamp | index on created_at |

## contact_list_member
| column | type | notes |
|---|---|---|
| list_id | uuid → contact_list on delete cascade | pk (list_id, contact_id) |
| contact_id | uuid → contact on delete cascade | index |
| added_at | timestamp | |

## contact_import
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| list_id | uuid → contact_list on delete set null | |
| file_name | text | ≤ 255 |
| rows | int | rows received so far (cap 50,000) |
| created, updated, skipped, invalid | int | counters |
| created_by_id | text → user | |
| created_at, finished_at | timestamp | |

## suppression
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| kind | text check in (`email`, `domain`) | unique (kind, value) |
| value | text | lower case |
| created_by_id | text → user null | null when added by the system (005 unsubscribe) |
| created_at | timestamp | |
