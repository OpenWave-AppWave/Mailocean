import { Extension, mergeAttributes, Node } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import StarterKit from "@tiptap/starter-kit";
import { imageId, isLinkAllowed, MAX_IMAGE_WIDTH } from "@/lib/mailing/content";

// The same elements as `content.ts` knows; the server rebuilds every document from them, whatever arrives.

const Align = Extension.create({
  name: "align",
  addGlobalAttributes: () => [
    {
      types: ["paragraph", "heading", "image", "button"],
      attributes: {
        align: {
          default: null,
          parseHTML: (element) => (["center", "right"].includes(element.style.textAlign) ? element.style.textAlign : null),
          renderHTML: ({ align }) => (align ? { style: `text-align:${align}`, "data-align": align } : {}),
        },
      },
    },
  ],
});

const Button = Node.create({
  name: "button",
  group: "block",
  content: "inline*",
  marks: "bold italic",
  defining: true,
  addAttributes: () => ({ href: { default: "" } }),
  parseHTML: () => [{ tag: "div[data-mail-button]", getAttrs: (element) => ({ href: element.getAttribute("data-href") ?? "" }) }],
  // A plain element, not a link: a click in the editor puts the cursor there.
  renderHTML: ({ node, HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-mail-button": "", "data-href": node.attrs.href, href: null }), ["span", {}, 0]],
  addKeyboardShortcuts() {
    return {
      // Enter ends the button instead of making a second one.
      Enter: () => this.editor.isActive("button") && this.editor.chain().insertContentAt(this.editor.state.selection.$from.after(), { type: "paragraph" }).focus().run(),
    };
  },
});

const Panel = Node.create({ name: "panel", group: "block", content: "block+", defining: true, parseHTML: () => [{ tag: "div[data-mail-panel]" }], renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-mail-panel": "" }), 0] });
const Columns = Node.create({ name: "columns", group: "block", content: "column{2,3}", isolating: true, parseHTML: () => [{ tag: "div[data-mail-columns]" }], renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-mail-columns": "" }), 0] });
const Column = Node.create({
  name: "column",
  content: "(paragraph | heading | bulletList | orderedList | blockquote | horizontalRule | image | button | panel)+",
  isolating: true,
  parseHTML: () => [{ tag: "div[data-mail-column]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-mail-column": "" }), 0],
});

const MailImage = Image.extend({
  // No pasted pictures from elsewhere: only the library's are kept by the server.
  parseHTML: () => [{ tag: "img[src]", getAttrs: (element) => (imageId(element.getAttribute("src")) ? null : false) }],
  addAttributes() {
    return { src: { default: null }, alt: { default: "" }, width: { default: MAX_IMAGE_WIDTH }, href: { default: "", renderHTML: () => ({}) } };
  },
});

export const mailExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    code: false,
    codeBlock: false,
    // It would add an empty paragraph by itself, and the message would count as changed.
    trailingNode: false,
    link: { openOnClick: false, autolink: false, defaultProtocol: "https", isAllowedUri: (url) => isLinkAllowed(url), HTMLAttributes: { target: null, rel: null, class: null } },
  }),
  Align,
  Button,
  Panel,
  Columns,
  Column,
  MailImage,
];
