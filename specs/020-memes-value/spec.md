# 020 Memes in follow-ups and a value message after a no

## Why

The owner wants follow-ups that stand out (a meme) and, when someone declines, one last useful message (free value) instead of silence. Research: one small image with real text around it does not hurt deliverability by itself; image-only mails, several images, heavy files and images in the first cold message do ([GlockApps](https://glockapps.com/blog/images-and-email-deliverability), [GTM Bud](https://gtmbud.com/blog/do-images-hurt-cold-email-deliverability), [PlusVibe](https://plusvibe.ai/blog/images-in-cold-email)).

## Decisions (owner's answers, 2026-12-13)

1. **Memes come from a library** the team uploads (PNG, JPG, GIF); a step variant picks one. No AI-generated or captioned images.
2. **Inline (CID)**: the image travels inside the message, visible without "show images", no tracking, no link to the app's domain.
3. **Value message after** "not interested" and "not now". Never after "unsubscribe".
4. **Approval**: the message is prepared automatically and waits in Replies; a member reads, edits and sends it, or dismisses it.
5. **Content**: the campaign's template (variables as in the sequence) opened by one AI sentence that refers to the reply.
6. **Extras**: the value message may carry a meme and a PDF attachment from the library.

Fixed without asking: at most one meme per message, never in the first step (the server refuses it); A/B "with meme / without" uses the existing variants; every image has alt text.

## Behaviour

- Library (Campaigns → Library): images up to 500 KB and 4096 px per side, PDFs up to 2 MB, at most 200 items. The type comes from the file's bytes; SVG and anything else is refused. JPEG and PNG lose their metadata (EXIF, XMP, text chunks, comments). Items in use cannot be deleted.
- A message with a meme gets an HTML part (escaped text, clickable links, the image after the body, then signature and footer) next to the plain-text part, which shows `[alt text]` where the image is. Messages without a meme stay plain text as before.
- Value drafts: one per contact and campaign, whatever happens later (a second "no" gets nothing new). A category changed to anything else withdraws a pending draft. Blocked addresses get no draft; sending checks the blocklist again.
- Sending a value draft goes through the member reply path (same mailbox, same thread, daily ceiling, confirmation when another address wrote) under the draft's own id, so two members approving it send it once. The member may leave out the meme or the PDF.
- Replies shows "Value to approve" on such rows and a "Value waiting" filter.

## Security requirements

- SR-2001 Uploads are trusted by content only: magic bytes decide the type; SVG/HTML never stored; size limits before parsing.
- SR-2002 Library files are served to members only, with the stored type, `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, PDFs as downloads; file names are sanitised for headers.
- SR-2003 HTML parts are built from escaped text only; template or alt text cannot inject markup.
- SR-2004 The AI sentence cannot carry links or addresses (`sanitizeLine`); the AI sees the template and the reply, never the filled-in personal text.
- SR-2005 Nothing goes out without a member's action; dismissed drafts cannot be sent; blocked addresses are refused at send time.
- SR-2006 Photo metadata (location, device) never reaches recipients.

## Out of scope

AI-generated or captioned memes, hosted (linked) images, memes in hand-written replies, automatic sending of value messages, value-message statistics.
