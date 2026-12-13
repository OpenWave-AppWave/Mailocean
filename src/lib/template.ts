// Campaign template language: {{field}}, {{field|fallback}}, spintax {a|b|c} and {{#if field}}…{{else}}…{{/if}}
// (nesting allowed).
// Text substitution only: nothing is evaluated, no object properties are read, no HTML is produced.

export const CONTACT_FIELDS = ["firstName", "lastName", "company", "title", "website", "phone", "email"] as const;
export const SENDER_FIELDS = ["senderName"] as const;
export const AI_FIELDS = ["aiLine"] as const;

// No two adjacent parts can match the same characters, so matching stays linear (no ReDoS on 10,000 chars).
const VARIABLE = /\{\{\s*([A-Za-z0-9_]+)\s*(?:\|([^{}]*))?\}\}/g;
// Private-use characters mark cut-out pieces while spintax is resolved; they cannot come from a template
// because `toTemplateText` removes them.
const VAR_OPEN = "\uE000";
const VAR_CLOSE = "\uE001";
const LITERAL_OPEN = "\uE002";
const LITERAL_CLOSE = "\uE003";
// Matches one tag; pairing happens in `parseConditions` with a stack, so nesting never needs backtracking.
const CONDITION = /\{\{\s*(?:#if\s+([A-Za-z0-9_]+)|(else)|\/if)\s*\}\}/g;
export const MISSING_OPEN = "\uE004";
export const MISSING_CLOSE = "\uE005";

export const toTemplateText = (text: string) => text.replace(/[\uE000-\uE005\u0000]/g, "");

type Extracted = { text: string; variables: { name: string; fallback?: string }[] };

type ConditionTag = { start: number; end: number; kind: "if" | "else" | "end"; name: string; balanced: boolean };

/** Condition tags in order; `balanced` is false for stray `else`/`/if`, a second `else` and unclosed `#if`. */
function parseConditions(template: string) {
  const tags: ConditionTag[] = [];
  const open: { if: ConditionTag; else?: ConditionTag }[] = [];
  for (const m of template.matchAll(CONDITION)) {
    const tag: ConditionTag = { start: m.index, end: m.index + m[0].length, kind: m[1] ? "if" : m[2] ? "else" : "end", name: m[1] ?? "", balanced: false };
    tags.push(tag);
    const top = open.at(-1);
    if (tag.kind === "if") open.push({ if: tag });
    else if (!top) continue;
    else if (tag.kind === "else") top.else ??= tag;
    else {
      open.pop();
      tag.balanced = top.if.balanced = true;
      if (top.else) top.else.balanced = true;
    }
  }
  return tags;
}

/** Keeps the taken branches only; unbalanced tags become placeholders for `restoreLiterals`. */
function resolveConditions(template: string, values: ReadonlyMap<string, string>) {
  const literals: string[] = [];
  const stack: { outer: boolean; truthy: boolean }[] = [];
  let text = "";
  let pos = 0;
  let active = true;
  for (const tag of parseConditions(template)) {
    if (active) text += template.slice(pos, tag.start);
    pos = tag.end;
    if (!tag.balanced) {
      if (active) text += `${LITERAL_OPEN}${literals.push(template.slice(tag.start, tag.end)) - 1}${LITERAL_CLOSE}`;
    } else if (tag.kind === "if") {
      const truthy = Boolean(values.get(tag.name)?.trim());
      stack.push({ outer: active, truthy });
      active &&= truthy;
    } else {
      // A balanced else or /if always has its #if frame on the stack.
      const frame = stack[stack.length - 1];
      if (tag.kind === "else") active = frame.outer && !frame.truthy;
      else {
        stack.pop();
        active = frame.outer;
      }
    }
  }
  if (active) text += template.slice(pos);
  return { text, literals };
}

function extractVariables(template: string): Extracted {
  const variables: Extracted["variables"] = [];
  const text = template.replace(VARIABLE, (_, name: string, fallback?: string) => {
    variables.push({ name, fallback: fallback?.trim() || undefined });
    return `${VAR_OPEN}${variables.length - 1}${VAR_CLOSE}`;
  });
  return { text, variables };
}

/** Stable choice among `count` options for a seed: the A/B variant a contact gets for a step. */
export const pickIndex = (seed: string, count: number) => hash(seed) % count;

/** FNV-1a: a stable 32-bit seed from any string. */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** One pass with a stack: linear in the template length however deep the nesting goes. */
function resolveSpintax(text: string, seed: string) {
  // Each frame holds the options of one open group; frame 0 is the text outside any group.
  const stack: string[][] = [[""]];
  let n = 0;
  const append = (part: string) => {
    const frame = stack[stack.length - 1];
    frame[frame.length - 1] += part;
  };
  for (const ch of text) {
    if (ch === "{") stack.push([""]);
    else if (ch === "|" && stack.length > 1) stack[stack.length - 1].push("");
    else if (ch === "}" && stack.length > 1) {
      const options = stack.pop() as string[];
      // A group without "|" is literal text in braces, kept as is.
      append(options.length < 2 ? `{${options[0]}}` : options[hash(`${seed}:${n++}`) % options.length]);
    } else append(ch);
  }
  // Unclosed groups stay as written.
  while (stack.length > 1) append(`{${(stack.pop() as string[]).join("|")}`);
  return stack[0][0];
}

export type TemplateIssue = { code: "unknown_variable"; name: string } | { code: "unbalanced_braces" } | { code: "unbalanced_condition" };

/** Problems that make a template unusable, the variables it substitutes (both branches) and the condition fields. */
export function checkTemplate(template: string, known: ReadonlySet<string>) {
  const tags = parseConditions(template);
  const conditions = [...new Set(tags.filter((tag) => tag.kind === "if").map((tag) => tag.name))];
  // A marker instead of "" keeps text around a removed tag from joining into a new variable.
  const { text, variables } = extractVariables(template.replace(CONDITION, LITERAL_OPEN));
  const issues: TemplateIssue[] = [];
  let depth = 0;
  for (const ch of text) {
    if (ch === "{") depth++;
    else if (ch === "}" && --depth < 0) break;
  }
  if (depth !== 0) issues.push({ code: "unbalanced_braces" });
  if (!tags.every((tag) => tag.balanced)) issues.push({ code: "unbalanced_condition" });
  for (const name of new Set([...variables.map((v) => v.name), ...conditions])) if (!known.has(name)) issues.push({ code: "unknown_variable", name });
  return { issues, variables, conditions };
}

/**
 * Renders a template for one recipient. `seed` fixes the spintax choices (contact + step + variant), so the
 * preview and the sent message are the same. Missing values without a fallback are reported, and optionally
 * wrapped in MISSING markers for highlighting.
 */
export function renderTemplate(template: string, values: ReadonlyMap<string, string>, seed: string, options: { markMissing?: boolean } = {}) {
  const conditioned = resolveConditions(template, values);
  const { text, variables } = extractVariables(conditioned.text);
  const missing = new Set<string>();
  const spun = resolveSpintax(text, seed);
  const rendered = spun.replace(new RegExp(`${VAR_OPEN}(\\d+)${VAR_CLOSE}`, "g"), (_, index: string) => {
    const { name, fallback } = variables[Number(index)];
    const value = values.get(name)?.trim() || fallback;
    if (value) return value;
    missing.add(name);
    return options.markMissing ? `${MISSING_OPEN}${name}${MISSING_CLOSE}` : "";
  });
  const restored = rendered.replace(new RegExp(`${LITERAL_OPEN}(\\d+)${LITERAL_CLOSE}`, "g"), (_, index: string) => conditioned.literals[Number(index)]);
  return { text: restored, missing: [...missing] };
}

/** Subjects are a single header line: line breaks of any kind and control characters become spaces (header injection). */
export const toSubjectLine = (text: string) =>
  text
    // Bidi controls too: a contact value must not make a subject display as something else.
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

/**
 * How templates use {{aiLine}}: not at all, only where a missing line is harmless (with a fallback or as a
 * condition), or somewhere a missing line would leave a gap.
 */
export function aiLineUsage(templates: string[]): "none" | "fallback" | "required" {
  let used = false;
  for (const template of templates) {
    const { variables, conditions } = checkTemplate(template, new Set());
    for (const v of variables) if (v.name === "aiLine" && !v.fallback) return "required";
    used ||= conditions.includes("aiLine") || variables.some((v) => v.name === "aiLine");
  }
  return used ? "fallback" : "none";
}
