"use client";

import type { Editor } from "@tiptap/react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { cn } from "cn";
import { AlignCenter, AlignLeft, AlignRight, Bold, Braces, Italic, Link2, List, ListOrdered, Plus, Redo2, Underline, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import type { BrandLook } from "@/db/schema";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BRAND_FONTS } from "@/lib/mailing/brand-look";
import { isLinkAllowed, type MailNode, MAX_IMAGE_WIDTH } from "@/lib/mailing/content";
import { mailExtensions } from "./extensions";
import "./mail-editor.css";

export type LibraryImage = { id: string; name: string; alt: string | null };
type Props = { id: string; label: string; doc: MailNode; onChange: (doc: MailNode) => void; look: BrandLook; variables: string[]; images: LibraryImage[]; mast: ReactNode };

const paragraph = (text?: string) => ({ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) });

export default function MailEditor({ id, label, doc, onChange, look, variables, images, mast }: Props) {
  const t = useTranslations("marketing.editor");
  // What the editor last gave away: another document (discard, a new template) goes into it, its own does not come back.
  const own = useRef(doc);
  const editor = useEditor({
    extensions: mailExtensions,
    content: doc,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: { attributes: { id, role: "textbox", "aria-multiline": "true", "aria-label": label, class: "mail-canvas-text" } },
    onUpdate: ({ editor }) => {
      // Plain objects: the editor's attributes have no prototype, and a Server Action does not take such ones.
      own.current = JSON.parse(JSON.stringify(editor.getJSON())) as MailNode;
      onChange(own.current);
    },
  });
  useEffect(() => {
    if (!editor || doc === own.current) return;
    own.current = doc;
    editor.commands.setContent(doc, { emitUpdate: false });
  }, [editor, doc]);

  const colours = { "--mail-background": look.background, "--mail-surface": look.surface, "--mail-text": look.text, "--mail-accent": look.accent, "--mail-button-text": look.buttonText, "--mail-radius": `${look.radius}px`, "--mail-font": BRAND_FONTS[look.font as keyof typeof BRAND_FONTS] } as CSSProperties;
  return (
    <div className="shadow-[inset_0_0_0_1px_var(--border)]">
      {editor ? <Toolbar editor={editor} canvas={id} variables={variables} images={images} /> : <div className="h-12" />}
      {editor && <Settings editor={editor} />}
      <div className="mail-canvas isolate m-px mt-0" style={colours}>
        <div className="mail-canvas-page">
          <div className="mail-canvas-mast">{mast}</div>
          {editor ? <EditorContent editor={editor} /> : <div className="h-96" aria-busy="true" aria-label={t("loading")} />}
        </div>
      </div>
    </div>
  );
}

function Tool({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick} className={cn(active && "bg-foreground text-background hover:bg-foreground")}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const STYLES = ["paragraph", "h1", "h2", "h3"] as const;

function Toolbar({ editor, canvas, variables, images }: { editor: Editor; canvas: string; variables: string[]; images: LibraryImage[] }) {
  const t = useTranslations("marketing.editor");
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      style: e.isActive("heading") ? `h${e.getAttributes("heading").level}` : "paragraph",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      link: e.isActive("link"),
      bullets: e.isActive("bulletList"),
      numbers: e.isActive("orderedList"),
      align: (["button", "image", "heading", "paragraph"].map((n) => (e.isActive(n) ? e.getAttributes(n).align : undefined)).find((a) => a !== undefined) ?? null) as string | null,
      inColumns: e.isActive("columns"),
      undo: e.can().undo(),
      redo: e.can().redo(),
    }),
  });
  const run = () => editor.chain().focus();
  const align = (value: string | null) => {
    const type = ["button", "image", "heading", "paragraph"].find((n) => editor.isActive(n));
    if (type) run().updateAttributes(type, { align: value }).run();
  };
  const column = () => ({ type: "column", content: [{ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: t("sample.heading") }] }, paragraph(t("sample.text"))] });
  const insert = (content: object) => run().insertContent(content).run();
  // Menus give the focus back to their button; the cursor belongs in the text.
  const toText = (event: Event) => {
    event.preventDefault();
    editor.commands.focus();
  };

  return (
    <div role="toolbar" aria-label={t("toolbar")} aria-controls={canvas} className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b border-border bg-background px-2 py-2 max-md:top-12">
      <Select aria-label={t("style")} className="w-36" value={state.style} onValueChange={(style) => (style === "paragraph" ? run().setParagraph().run() : run().setHeading({ level: Number(style[1]) as 1 | 2 | 3 }).run())} options={STYLES.map((s) => ({ value: s, label: t(`styles.${s}`) }))} />
      <Tool label={t("bold")} active={state.bold} onClick={() => run().toggleBold().run()}>
        <Bold aria-hidden />
      </Tool>
      <Tool label={t("italic")} active={state.italic} onClick={() => run().toggleItalic().run()}>
        <Italic aria-hidden />
      </Tool>
      <Tool label={t("underline")} active={state.underline} onClick={() => run().toggleUnderline().run()}>
        <Underline aria-hidden />
      </Tool>
      {/* A new link starts empty and is filled in the settings below; without words selected there is nothing to link. */}
      <Tool label={state.link ? t("unlink") : t("link")} active={state.link} onClick={() => (state.link ? run().extendMarkRange("link").unsetLink().run() : !editor.state.selection.empty && run().setLink({ href: "https://example.com" }).run())}>
        <Link2 aria-hidden />
      </Tool>
      <Tool label={t("bullets")} active={state.bullets} onClick={() => run().toggleBulletList().run()}>
        <List aria-hidden />
      </Tool>
      <Tool label={t("numbers")} active={state.numbers} onClick={() => run().toggleOrderedList().run()}>
        <ListOrdered aria-hidden />
      </Tool>
      <Tool label={t("left")} active={state.align === null} onClick={() => align(null)}>
        <AlignLeft aria-hidden />
      </Tool>
      <Tool label={t("center")} active={state.align === "center"} onClick={() => align("center")}>
        <AlignCenter aria-hidden />
      </Tool>
      <Tool label={t("right")} active={state.align === "right"} onClick={() => align("right")}>
        <AlignRight aria-hidden />
      </Tool>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="secondary" size="sm">
            <Plus aria-hidden />
            {t("insert")}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" onCloseAutoFocus={toText}>
          <DropdownMenuItem onSelect={() => insert({ type: "button", attrs: { href: "https://example.com" }, content: [{ type: "text", text: t("sample.button") }] })}>{t("button")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => insert({ type: "panel", content: [paragraph(t("sample.text"))] })}>{t("panel")}</DropdownMenuItem>
          {!state.inColumns && [2, 3].map((n) => (
            <DropdownMenuItem key={n} onSelect={() => insert({ type: "columns", content: Array.from({ length: n }, column) })}>
              {t("columns", { count: n })}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => run().toggleBlockquote().run()}>{t("quote")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => run().setHorizontalRule().run()}>{t("divider")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Select
        aria-label={t("image")}
        className="w-36"
        value=""
        placeholder={t("image")}
        disabled={images.length === 0}
        options={images.map((i) => ({ value: i.id, label: i.name }))}
        onValueChange={(chosen) => {
          const image = images.find((i) => i.id === chosen);
          if (image) insert({ type: "image", attrs: { src: `/api/media/${image.id}`, alt: image.alt ?? "", width: MAX_IMAGE_WIDTH } });
        }}
      />
      {variables.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="sm">
              <Braces aria-hidden />
              {t("variable")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={toText}>
            {variables.map((name) => (
              <DropdownMenuItem key={name} className="font-mono text-xs" onSelect={() => insert({ type: "text", text: `{{${name}}}` })}>
                {`{{${name}}}`}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <span className="ml-auto flex gap-1">
        <Tool label={t("undo")} disabled={!state.undo} onClick={() => run().undo().run()}>
          <Undo2 aria-hidden />
        </Tool>
        <Tool label={t("redo")} disabled={!state.redo} onClick={() => run().redo().run()}>
          <Redo2 aria-hidden />
        </Tool>
      </span>
    </div>
  );
}

/** The address of the link or button the cursor is in, and the size and description of a chosen picture. */
function Settings({ editor }: { editor: Editor }) {
  const t = useTranslations("marketing.editor");
  const chosen = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const type = e.isActive("image") ? "image" : e.isActive("button") ? "button" : e.isActive("link") ? "link" : null;
      const a = type ? e.getAttributes(type) : {};
      return { type, href: String(a.href ?? ""), alt: String(a.alt ?? ""), width: Number(a.width ?? MAX_IMAGE_WIDTH), at: type ? e.state.selection.from : 0 };
    },
  });
  // What is being typed: a half-written address is not put into the message.
  const [typed, setTyped] = useState<string | null>(null);
  const [seen, setSeen] = useState(chosen.href);
  if (seen !== chosen.href) {
    setSeen(chosen.href);
    setTyped(null);
  }
  const { type } = chosen;
  if (!type) return null;
  const href = typed ?? chosen.href;
  const set = (attributes: Record<string, string | number>) => (type === "link" ? editor.chain().extendMarkRange("link").updateAttributes("link", attributes).run() : editor.chain().updateAttributes(type, attributes).run());
  const wrong = href !== "" && !isLinkAllowed(href);
  return (
    <div role="group" aria-label={t(`settings.${type}`)} className="grid items-start gap-3 border-b border-border bg-muted px-3 py-3 @xl/main:grid-cols-[1fr_1fr_9rem]">
      <Field
        id="mail-href"
        label={type === "image" ? t("imageLink") : t("address")}
        value={href}
        maxLength={2000}
        placeholder="https://"
        autoComplete="off"
        error={wrong || (href === "" && type !== "image") ? t("addressWrong") : undefined}
        onChange={(e) => {
          const next = e.target.value.trim();
          setTyped(next);
          if ((next === "" && type === "image") || isLinkAllowed(next)) set({ href: next });
        }}
      />
      {type === "image" && (
        <>
          <Field id="mail-alt" label={t("alt")} maxLength={200} value={chosen.alt} onChange={(e) => set({ alt: e.target.value })} />
          <div className="grid gap-1.5">
            <Label htmlFor="mail-width">{t("width", { width: chosen.width })}</Label>
            <input id="mail-width" type="range" min={40} max={MAX_IMAGE_WIDTH} step={10} value={chosen.width} onChange={(e) => set({ width: Number(e.target.value) })} className="h-8 accent-foreground" />
          </div>
        </>
      )}
    </div>
  );
}
