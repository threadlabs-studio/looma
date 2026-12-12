import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as EditorNode } from "@tiptap/pm/model";
import { parse, stringify, type Attributes, type ConversionOptions, type Document, type Node } from "expressmark";
import { renderHtml } from 'expressmark/render';
import { assignLoomaHeadingIds, LOOMA_CALLOUT_TONE_ALIASES, LOOMA_CALLOUT_TONES, LOOMA_CHIP_TONES, parseLoomaFenceInfo } from "../markdown";
import { getReferenceDisplay, type LoomaReferenceMap } from "./reference-display";
import { pictureHtml, readPictureHtml, normalizeImageSources } from "./image-sources";
import { fileAttachmentHtml, readFileAttachmentHtml } from './extensions/file-attachment';
import { isHeadingAlignment } from "./heading-alignment";
import { mapProseSourcePositions, type EditorMarkdownPositionMap } from "./prose-source-positions";
export type { EditorMarkdownAffinity, EditorMarkdownPositionMap, EditorMarkdownRange } from "./prose-source-positions";

/** Conversion-time display snapshot, independent from the authored editor document. */
export interface EditorMarkdownConversionOptions extends ConversionOptions {
  references?: LoomaReferenceMap;
  /** Write current links and stable heading IDs for portable exports; authored navigation is preserved. Defaults to a reader-built placeholder. */
  tableOfContents?: "placeholder" | "entries";
  /**
   * The Markdown the document was read from. Its front matter, every block the editor left
   * unchanged and the spacing between them are written back byte for byte; an edited block keeps
   * the spellings it still reads as.
   */
  original?: string;
}

/**
 * A conversion cannot faithfully represent the named input at this document location.
 * @failure Callers retain the original document and can report the unsupported feature and path.
 */
export class EditorMarkdownConversionError extends Error {
  constructor(readonly path: string, readonly feature: string) {
    super(`Cannot convert ${feature} at ${path} without losing document data.`);
    this.name = "EditorMarkdownConversionError";
  }
}

const fail = (path: string, feature: string): never => { throw new EditorMarkdownConversionError(path, feature); };
const fields = (node: JSONContent, names: string[], path: string) => {
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (value !== null && value !== undefined && !names.includes(name)) fail(path, `attribute ${name}`);
  }
};
const string = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const title = (value: string): Node => ({ type: "title", value });
const content = (node: Node) => node.body ?? node.children ?? (node.value !== undefined ? [{ type: "text", value: node.value }] : []);
const text = (node: Node): string => node.value ?? content(node).map(text).join("");
const plainTitle = (node: Node | string | undefined, path: string): string => {
  if (node === undefined) return "";
  if (typeof node === "string" || node.type !== "title" || node.id || node.attributes || node.body || node.children?.some(child => child.type !== "text" || child.id || child.attributes)) fail(path, "formatted or attributed title");
  return text(node as Node);
};
const AST_FIELDS: Record<string, string[]> = {
  text: [], paragraph: [], lineBlock: [], html: ["display"], htmlElement: ['display', 'tag', 'open', 'close'], group: ['display', 'tag'], heading: ["level"], break: [], softBreak: [], horizontalRule: [], blockquote: [],
  list: ["ordered", "start", "tight"], listItem: ["checked"], code: ["language", "meta", "title"], math: ["meta", "title"], inlineMath: [], image: ["url", "alt", "title"],
  inline: ["subType", "ref"], container: ["subType", "title", "spelling", "titleSpelling"], leaf: ["subType"], table: ["align", "title"], tableRow: [], tableCell: ["header", "colSpan", "rowSpan"],
  strong: [], emphasis: [], delete: [], underline: [], highlight: [], inlineCode: [], link: ["url", "title"], linkReference: ["label", "referenceType"],
  footnoteReference: ["label"], footnoteDefinition: ["label"], definition: ["label", "url", "title"],
};
// Link reference labels match as CommonMark matches them: trimmed, spaces collapsed, case folded.
const referenceKey = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();
// The editor's own link defaults, which a Markdown link without attributes reads as.
const LINK_DEFAULTS: Record<string, string> = { target: "_blank", rel: "noopener noreferrer" };
const ALIGN: Record<string, string> = { start: "left", center: "center", end: "right", left: "left", right: "right" };

const has = (attrs: Attributes, key: string, value: unknown) => {
  if (typeof value === "string" || typeof value === "boolean") attrs[key] = value;
  else if (typeof value === "number" && Number.isFinite(value)) attrs[key] = String(value);
};
const compact = (type: string, children: Node[], extra: Partial<Node> = {}): Node => children.length === 0 || children.every(node => node.type === "text" && Object.keys(node).every(key => key === "type" || key === "value"))
  ? { type, ...extra, value: children.map(node => node.value).join("") }
  : { type, ...extra, children };
function findNode(document: Node, predicate: (node: Node) => boolean): Node | undefined {
  if (predicate(document)) return document;
  for (const child of document.body ?? document.children ?? []) {
    const found = findNode(child, predicate); if (found) return found;
  }
  return undefined;
}
function safeBackground(value: unknown, path: string) {
  if (typeof value !== "string") fail(path, "nonstring table background");
  // A color is one CSS value, not a declaration list. The shared maintained
  // HTML policy decides which color values can actually enter native CSS.
  if ((value as string).includes(";")) fail(path, "table background containing declarations");
  const style = `background-color:${value}`;
  const probe = parse(stringify({ type: "document", version: 1, body: [{ type: "paragraph", value: "color", attributes: { style } }] }), { syntax: "compatible" });
  const accepted = findNode(probe, node => typeof node.attributes?.style === "string")?.attributes?.style;
  if (typeof accepted !== "string" || accepted.replace(/\s/g, "").replace(/;$/, "") !== style.replace(/\s/g, "")) fail(path, "unsafe or unsupported table background");
}
function safeNavigation(value: unknown, image: boolean, path: string) {
  if (typeof value !== "string") fail(path, "nonstring navigation URL");
  const target: Node = image ? { type: "image", url: value as string, alt: "image" } : { type: "link", url: value as string, value: "link" };
  const probe = parse(stringify({ type: "document", version: 1, body: [{ type: "paragraph", children: [target] }] }), { syntax: "compatible" });
  const node = findNode(probe, child => child.type === (image ? "image" : "link"));
  if (node?.url !== value) fail(path, "unsafe or unsupported navigation URL");
}

const MARKS: Record<string, string> = { bold: "strong", italic: "emphasis", strike: "delete", underline: "underline", highlight: "highlight", code: "inlineCode", loomaMath: "inlineMath", link: "link" };

// Saved editor fences predate the shared attribute syntax. Translate only known
// tokens; quoted extension metadata stays opaque and ranges remain strings.
function legacyCodePresentation(code: Node, path: string): Node {
  let remaining = code.meta ?? "";
  let unknown = "";
  let translated = false;
  const attributes: Attributes = { ...code.attributes };
  const result: Node = { ...code, attributes };
  while (remaining) {
    const spacing = /^[ \t]+/.exec(remaining)?.[0];
    if (spacing) { unknown += spacing; remaining = remaining.slice(spacing.length); continue; }
    const token = /^(?:title="([^"]*)"|\{(\d+(?:[ \t]*-[ \t]*\d+)?(?:[ \t]*,[ \t]*\d+(?:[ \t]*-[ \t]*\d+)?)*)\}|:(no-)?line-numbers)(?=$|[ \t:{])/.exec(remaining);
    if (token) {
      const key = token[1] !== undefined ? "title" : token[2] !== undefined ? "highlight" : "showLineNumbers";
      const value = token[1] ?? (token[2] !== undefined ? token[2].replace(/[ \t]/g, "") : token[3] === undefined);
      const previous = key === "title" ? result.title : attributes[key];
      if (previous !== undefined && previous !== value) fail(path, `conflicting code ${key} metadata`);
      if (key === "title") result.title = value as string;
      else attributes[key] = value;
      remaining = remaining.slice(token[0].length);
      translated = true;
      continue;
    }
    const opaque = /^(?:[^"' \t]+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')+/.exec(remaining)?.[0] ?? remaining[0]!;
    unknown += opaque;
    remaining = remaining.slice(opaque.length);
  }
  if (!translated) return code;
  delete result.meta;
  if (unknown.trim()) result.meta = unknown.trim();
  if (!Object.keys(attributes).length) delete result.attributes;
  return result;
}
const REVERSE_MARKS = Object.fromEntries(Object.entries(MARKS).map(([left, right]) => [right, left]));

interface Heading { text: string; id?: string; node: JSONContent }
interface ProjectionContext { headingIds: WeakMap<JSONContent, string>; headings: Heading[]; tableOfContents?: "placeholder" | "entries"; custom: Set<JSONContent>; references: LoomaReferenceMap; definitions: Map<string, JSONContent> }
const displayText = (node: JSONContent, references: LoomaReferenceMap): string => {
  if (node.type === "loomaReference") return references[`link:${node.attrs?.id}`]?.label ?? string(node.attrs?.label, string(node.attrs?.id));
  if (node.type === "mention") return `@${references[`mention:${node.attrs?.id}`]?.label ?? string(node.attrs?.label, string(node.attrs?.id))}`;
  return node.text ?? (node.content ?? []).map(child => displayText(child, references)).join("");
};

// Headings in document order; navigation participates only when allocating portable anchors.
function headingsOf(document: JSONContent, references: LoomaReferenceMap, includeNavigation = false): Heading[] {
  const headings: Heading[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "heading") headings.push({ node, text: displayText(node, references).trim(), id: node.attrs?.id ? string(node.attrs.id) : undefined });
    else if (includeNavigation || node.type !== "loomaTableOfContents") for (const child of node.content ?? []) visit(child);
  };
  visit(document);
  return headings;
}

// Portable navigation derives from the same heading IDs as the reader, without adding
// generated bodies to the caller's native document. Skipped heading levels add no fake parents.
function tocBody(headings: Heading[], depth: number, ordered: boolean, ids: WeakMap<JSONContent, string>): Node[] {
  const roots: Node[] = [];
  const stack: { level: number; item: Node }[] = [];
  headings.forEach(heading => {
    const level = Number(heading.node.attrs?.level ?? 1);
    if (level > depth || !heading.text) return;
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const item: Node = { type: "listItem", body: [{ type: "paragraph", children: [{ type: "link", url: `#${ids.get(heading.node)}`, value: heading.text, attributes: { target: "_self", rel: "noopener noreferrer" } }] }] };
    const parent = stack[stack.length - 1]?.item;
    const destination = parent ? (parent.body ??= []) : roots;
    let list = destination[destination.length - 1];
    if (list?.type !== "list") { list = { type: "list", ordered, ...(ordered ? { start: 1 } : {}), children: [] }; destination.push(list); }
    list.children!.push(item);
    stack.push({ level, item });
  });
  return roots;
}

// The headings whose ID a reader would not derive from the written text, so they need `{#id}`.
// Marking a heading reserves its ID, which can change what later headings derive, so headings are
// marked one at a time, in order, until every derived ID matches.
function customHeadings(headings: Heading[]): Set<JSONContent> {
  const marked = new Set<number>();
  for (;;) {
    const derived = assignLoomaHeadingIds(headings.map(({ text, id }, index) => ({ text, id: marked.has(index) ? id : undefined })));
    const next = headings.findIndex(({ id }, index) => id && !marked.has(index) && derived[index] !== id);
    if (next < 0) return new Set([...marked].map(index => headings[index]!.node));
    marked.add(next);
  }
}

// The writer accepts newlines in a plain block value. Mixed inline content
// needs explicit interior soft-break nodes, including within a formatted span.
// A boundary newline stays literal text: a source soft break there can become
// block spacing, while the writer protects literal whitespace with entities.
function softLineBreaks(node: Node): Node[] {
  if (node.type !== "text" || !node.value?.includes("\n")) return [node];
  return node.value.split(/((?<!\n)\n(?!\n))/).filter(Boolean)
    .map((value, index, values) => value === "\n" && index > 0 && index < values.length - 1 ? { type: "softBreak" } : { type: "text", value });
}

// One native formatting range can span text and math runs. Project it as one
// Markdown range: adjacent wrappers would require HTML, which cannot hold math.
function joinFormatting(nodes: Node[]): Node[] {
  const result: Node[] = [];
  const formatting = (node: Node) => ["strong", "emphasis", "delete"].includes(node.type) && node.id === undefined && node.attributes === undefined;
  for (const node of nodes) {
    const previous = result.at(-1);
    if (previous && previous.type === node.type && formatting(previous) && formatting(node)) {
      if (previous.value !== undefined) {
        previous.children = [{ type: "text", value: previous.value }];
        delete previous.value;
      }
      (previous.children ??= []).push(...content(node));
    } else result.push({ ...node, ...(node.children ? { children: [...node.children] } : {}) });
  }
  return result.map(node => {
    if (!node.children) return node;
    const children = joinFormatting(node.children);
    return formatting(node) ? compact(node.type, children) : { ...node, children };
  });
}

function toNode(node: JSONContent, path: string, context: ProjectionContext): Node {
  let result = toBareNode(node, path, context);
  if (!node.marks?.length) return result;
  if (!["text", "mention", "loomaReference", "loomaChip", "loomaFootnoteReference", "loomaInlineImage", "hardBreak"].includes(node.type ?? "")) fail(path, "marks on a block node");
  for (const mark of [...(node.marks ?? [])].reverse()) {
    const type = MARKS[mark.type];
    if (!type) fail(path, `mark ${mark.type}`);
    if (mark.type === "highlight" && mark.attrs?.color != null) fail(path, "colored highlight (the default editor uses one highlight style)");
    fields({ attrs: mark.attrs }, mark.type === "link" ? ["href", "title", "target", "rel", "class", "reference", "referenceType"] : mark.type === "highlight" ? ["color"] : [], path);
    if (type === "link") {
      const attrs = mark.attrs ?? {};
      // A reference link stays one while its definition still gives its destination.
      const definition = typeof attrs.reference === "string" ? context.definitions.get(referenceKey(attrs.reference)) : undefined;
      if (definition && definition.attrs?.href === attrs.href && string(definition.attrs?.title) === string(attrs.title) && !attrs.class) {
        const spelled = attrs.referenceType === "collapsed" || attrs.referenceType === "shortcut";
        const referenceType = spelled && referenceKey(text(result)) !== referenceKey(attrs.reference) ? "full" : string(attrs.referenceType, "full");
        result = compact("linkReference", softLineBreaks(result), { label: attrs.reference, referenceType: referenceType as Node["referenceType"] });
        continue;
      }
      const attributes: Attributes = {};
      for (const key of ["target", "rel", "class"]) if (attrs[key] !== LINK_DEFAULTS[key]) has(attributes, key, attrs[key]);
      result = compact(type, softLineBreaks(result), { url: string(attrs.href), ...(attrs.title ? { title: string(attrs.title) } : {}), ...(Object.keys(attributes).length ? { attributes } : {}) });
    } else if (type === "inlineMath") {
      if (result.type !== "text") fail(path, "math combined with another mark");
      result = { type, value: result.value ?? "" };
    } else if (type === "inlineCode") {
      if (result.type !== "text") fail(path, "code combined with another mark");
      result = { type, value: result.value ?? "" };
    } else result = compact(type, softLineBreaks(result), mark.attrs?.color ? { attributes: { color: string(mark.attrs.color) } } : {});
  }
  return result;
}

// A code group labels each fence by its title, from the attributes or saved fence metadata, or its language.
const codeLabel = (code: Node) => (typeof code.title === "string" ? code.title : undefined) ?? parseLoomaFenceInfo(code.meta ?? "").title ?? code.language ?? "Code";

function toBareNode(node: JSONContent, path: string, context: ProjectionContext): Node {
  const attrs = node.attrs ?? {};
  const children = () => (node.content ?? []).map((child, index) => toNode(child, `${path}.body[${index}]`, context));
  const blocks = () => children().map(child => child.type === "image" ? { type: "paragraph", children: [child] } : child);
  const plain = (type: string, keys: string[] = [], extra: Partial<Node> = {}) => {
    fields(node, keys, path);
    const result = compact(type, joinFormatting(children()), extra);
    if ((type === "paragraph" || type === "heading") && result.children) {
      result.children = result.children.flatMap(softLineBreaks);
    }
    return result;
  };
  const block = (type: string, keys: string[] = [], extra: Partial<Node> = {}): Node => { fields(node, keys, path); return { type, ...extra, body: blocks() }; };
  switch (node.type) {
    case 'loomaFileAttachment': {
      fields(node, ['href', 'name', 'size', 'contentType'], path);
      safeNavigation(attrs.href, false, path);
      return { type: 'html', display: 'block', value: fileAttachmentHtml(attrs) };
    }
    case "loomaReference": {
      fields(node, ["id", "kind", "href", "label", "target"], path);
      if (!attrs.id || attrs.kind !== "link") fail(path, "invalid link reference identity");
      const display = context.references[`link:${attrs.id}`];
      const href = display?.href ?? string(attrs.href);
      safeNavigation(href, false, path);
      return { type: "link", url: href, value: display?.label ?? string(attrs.label, string(attrs.id)), attributes: { ref: string(attrs.id), target: string(attrs.target, "_self"), rel: "noopener noreferrer" } };
    }
    case "text": {
      fields(node, [], path);
      return { type: "text", value: node.text ?? "" };
    }
    case "paragraph": return plain("paragraph");
    case "loomaLineBlock": return plain("lineBlock");
    case "heading": {
      if (attrs.align != null && !isHeadingAlignment(attrs.align)) fail(path, "unsupported heading alignment");
      return plain("heading", ["level", "id", "align"], { level: Number(attrs.level ?? 1), ...(attrs.align != null ? { attributes: { align: attrs.align } } : {}), ...(context.headingIds.has(node) ? { id: context.headingIds.get(node)! } : context.custom.has(node) ? { id: string(attrs.id) } : {}) });
    }
    case "blockquote": return block("blockquote");
    case "horizontalRule": fields(node, [], path); return { type: "horizontalRule" };
    case "hardBreak": fields(node, [], path); return { type: "break" };
    case "bulletList": case "orderedList": case "taskList":
      fields(node, ["start"], path);
      // The editor gives every item its paragraphs, so a list is tight unless its source was loose.
      return { type: "list", ordered: node.type === "orderedList", ...(node.type === "orderedList" ? { start: Number(attrs.start ?? 1) } : {}), tight: true, children: children() };
    case "listItem": return block("listItem");
    case "taskItem": return block("listItem", ["checked"], { checked: attrs.checked === true });
    case "codeBlock": {
      fields(node, ["language", "meta"], path);
      if ((node.content ?? []).some(child => child.type !== "text" || child.marks?.length)) fail(path, "nonliteral code content");
      if (/[\r\n]/.test(string(attrs.meta)) || /[\s`~]/.test(string(attrs.language))) fail(path, "code fence information");
      const parsed = parse(`\`\`\`${string(attrs.language)} ${string(attrs.meta)}\n\`\`\``).body[0];
      // Expressmark reads a `math` fence as display math; the editor's block keeps no fence spelling.
      if (parsed?.type === "math") { const { source: _source, ...math } = parsed; return { ...math, value: (node.content ?? []).map(child => child.text ?? "").join("") }; }
      if (parsed?.type !== "code") fail(path, "code fence information");
      return { ...legacyCodePresentation(parsed, path), value: (node.content ?? []).map(child => child.text ?? "").join("") };
    }
    case "image": case "loomaInlineImage": {
      fields(node, ["src", "alt", "title", "width", "height", "placement", "responsive", "sources"], path);
      if (node.type === "loomaInlineImage" && attrs.placement != null && attrs.placement !== "block") fail(path, "block placement on an inline image");
      try {
        if (normalizeImageSources(attrs.sources).length) return { type: "html", display: node.type === "loomaInlineImage" ? "inline" : "block", value: pictureHtml(attrs, node.type === "loomaInlineImage") };
      } catch (error) { fail(path, String(error)); }
      const attributes: Attributes = {};
      // A block image is the default placement.
      for (const key of ["width", "height", "placement", "responsive"]) if (!(key === "placement" && attrs[key] === "block")) has(attributes, key, attrs[key]);
      return { type: "image", url: string(attrs.src), alt: string(attrs.alt), ...(attrs.title ? { title: string(attrs.title) } : {}), ...(Object.keys(attributes).length ? { attributes } : {}) };
    }
    case "mention":
      fields(node, ["id", "label"], path);
      return { type: "inline", subType: "mention", value: context.references[`mention:${attrs.id}`]?.label ?? string(attrs.label, string(attrs.id)), ...(attrs.id ? { ref: string(attrs.id) } : {}) };
    case "loomaChip":
      fields(node, ["label", "color"], path);
      return { type: "inline", subType: "chip", value: string(attrs.label), ...(string(attrs.color, "neutral") !== "neutral" ? { attributes: { tone: string(attrs.color) } } : {}) };
    case "loomaFootnoteReference":
      // The number and occurrence follow from the document's order.
      fields(node, ["label", "number", "occurrence"], path);
      return { type: "footnoteReference", label: string(attrs.label) };
    case "loomaFootnote": {
      const note = block("footnoteDefinition", ["label", "count", "number"], { label: string(attrs.label) });
      // An empty note is a definition with nothing after its colon.
      return note.body!.length === 1 && note.body![0]!.type === "paragraph" && !note.body![0]!.value && !note.body![0]!.children ? { ...note, body: [] } : note;
    }
    case "loomaLinkDefinition":
      fields(node, ["label", "href", "title"], path);
      return { type: "definition", label: string(attrs.label), url: string(attrs.href), ...(attrs.title ? { title: string(attrs.title) } : {}) };
    case "loomaCallout":
      return block("container", ["tone", "heading"], { subType: string(attrs.tone, "note"), ...(attrs.heading ? { title: title(string(attrs.heading)) } : {}) });
    case "loomaExpand":
      return block("container", ["summary", "open"], { subType: "details", title: title(string(attrs.summary, "Details")), ...(attrs.open === true ? { attributes: { open: true } } : {}) });
    case "loomaTabs": {
      fields(node, ["group", "codeGroup", "defaultValue", "queryString", "lazy"], path);
      for (const key of ["group", "defaultValue", "queryString"]) if (attrs[key] !== null && attrs[key] !== undefined && typeof attrs[key] !== "string") fail(path, `nonstring tab ${key}`);
      if (attrs.lazy !== null && attrs.lazy !== undefined && typeof attrs.lazy !== "boolean") fail(path, "nonboolean tab lazy flag");
      const panels = blocks();
      // A code group whose every panel is one fence labelled by its title or language needs no labels.
      const code = panels.map(panel => panel.body?.length === 1 && panel.body[0]!.type === "code" && !panel.attributes ? panel.body[0]! : undefined);
      if (attrs.codeGroup === true && attrs.defaultValue == null && attrs.queryString == null && attrs.lazy == null
        && code.every((fence, index) => fence && plainTitle(panels[index]!.title, path) === codeLabel(fence))) {
        return { type: "container", subType: "code-group", ...(attrs.group && attrs.group !== "code-group" ? { attributes: { group: string(attrs.group) } } : {}), body: code as Node[] };
      }
      const attributes: Attributes = {};
      for (const key of ["group", "queryString", "lazy"]) if (attrs[key] !== "") has(attributes, key, attrs[key]);
      has(attributes, "default", attrs.defaultValue);
      return { type: "container", subType: "tabs", ...(Object.keys(attributes).length ? { attributes } : {}), body: panels };
    }
    case "loomaTab": return block("container", ["label", "value"], { subType: "tab", title: title(string(attrs.label)), ...(attrs.value !== undefined && attrs.value !== null ? { attributes: { value: string(attrs.value) } } : {}) });
    case "loomaFigure": {
      fields(node, [], path);
      const image = node.content?.[0]; const caption = node.content?.[1];
      if (node.content?.length !== 2 || image?.type !== "image" || caption?.type !== "loomaFigcaption") fail(path, "figure shape");
      fields(caption!, [], `${path}.caption`);
      return { type: "container", subType: "figure", title: compact("title", (caption!.content ?? []).map((child, index) => toNode(child, `${path}.title[${index}]`, context))), body: [{ type: "paragraph", children: [toNode(image!, `${path}.body[0]`, context)] }] };
    }
    case "table": {
      fields(node, [], path);
      const rows = children();
      // One alignment per column, as a pipe table holds it, when every cell of the column shares it.
      const align = rows[0]?.children?.map((_cell, column) => rows.every(row => row.children?.length === rows[0]!.children!.length
        && row.children.every(cell => !cell.colSpan && !cell.rowSpan)
        && row.children[column]!.attributes?.textAlign === rows[0]!.children![column]!.attributes?.textAlign) ? rows[0]!.children![column]!.attributes?.textAlign : false);
      if (!align?.length || align.includes(false) || align.every(value => value === undefined)) return { type: "table", children: rows };
      for (const row of rows) for (const cell of row.children ?? []) {
        if (!cell.attributes) continue;
        delete cell.attributes.textAlign;
        if (!Object.keys(cell.attributes).length) delete cell.attributes;
      }
      return { type: "table", align: align.map(value => value === "left" ? "start" : value === "right" ? "end" : value === "center" ? "center" : null), children: rows };
    }
    case "tableRow": fields(node, [], path); return { type: "tableRow", children: children() };
    case "tableCell": case "tableHeader": {
      fields(node, ["colspan", "rowspan", "colwidth", "textAlign", "backgroundColor"], path);
      const attributes: Attributes = {};
      for (const key of ["textAlign", "backgroundColor"]) has(attributes, key, attrs[key]);
      if (attrs.colwidth != null) {
        if (!Array.isArray(attrs.colwidth) || attrs.colwidth.some(value => typeof value !== "number" || !Number.isFinite(value))) fail(path, "column widths");
        attributes.columnWidths = attrs.colwidth.join(",");
      }
      const colSpan = Number(attrs.colspan ?? 1); const rowSpan = Number(attrs.rowspan ?? 1);
      const body = blocks();
      // A cell of one paragraph holds its text, as a pipe table's cells do.
      const cell = body.length === 1 && body[0]!.type === "paragraph" ? { ...body[0]!, type: "tableCell" } : { type: "tableCell", body };
      return { ...cell, ...(node.type === "tableHeader" ? { header: true } : {}), ...(colSpan !== 1 ? { colSpan } : {}), ...(rowSpan !== 1 ? { rowSpan } : {}), ...(Object.keys(attributes).length ? { attributes } : {}) };
    }
    case "loomaTableOfContents": {
      fields(node, ["format", "depth"], path);
      const depth = Number(attrs.depth ?? 3); const format = string(attrs.format, "plain");
      // Readers derive automatic entries unless the caller requests a portable saved projection.
      if (!node.content?.length && context.tableOfContents !== "entries") {
        const attributes: Attributes = {};
        if (depth !== 3) attributes.depth = String(depth);
        if (format !== "plain") attributes.format = format;
        return { type: "leaf", subType: "toc", ...(Object.keys(attributes).length ? { attributes } : {}) };
      }
      return { type: "container", subType: "toc", attributes: { depth: String(depth), format }, body: node.content?.length ? blocks() : tocBody(context.headings, depth, format === "numbered", context.headingIds) };
    }
    default: return fail(path, `node ${node.type ?? "unknown"}`);
  }
}

/**
 * Maps an editor's saved JSON to the independent Expressive Markdown AST without DOM access.
 * @contract Unsupported nodes, marks and durable attributes throw with their location; input is never
 * mutated. Footnote and link definitions stay where they are, and a table of contents stays a
 * placeholder unless it holds authored navigation or `tableOfContents: "entries"` is requested.
 */
export function editorDocumentToExpressmark(document: JSONContent, options: EditorMarkdownConversionOptions = {}): Document {
  if (document.type !== "doc") fail("document", "non-document root");
  fields(document, [], "document");
  const colors = new Set<unknown>(); const urls = new Set<string>();
  const definitions = new Map<string, JSONContent>();
  const visit = (node: JSONContent) => {
    const attrs = node.attrs ?? {};
    if (node.type === "tableCell" || node.type === "tableHeader") {
      if (attrs.backgroundColor != null && !colors.has(attrs.backgroundColor)) { safeBackground(attrs.backgroundColor, "document"); colors.add(attrs.backgroundColor); }
      if (attrs.textAlign != null && !["left", "center", "right"].includes(String(attrs.textAlign))) fail("document", "unsupported table alignment");
    }
    if (node.type === "image" || node.type === "loomaInlineImage") {
      const key = `image:${attrs.src}`; if (!urls.has(key)) { safeNavigation(attrs.src, true, "document"); urls.add(key); }
      if (attrs.placement != null && !["block", "center", "wrap-left", "wrap-right"].includes(String(attrs.placement))) fail("document", "unsupported image placement");
      if (attrs.responsive != null && typeof attrs.responsive !== "boolean") fail("document", "nonboolean responsive flag");
    }
    if (node.type === "loomaLinkDefinition") {
      const key = `link:${attrs.href}`; if (!urls.has(key)) { safeNavigation(attrs.href, false, "document"); urls.add(key); }
      // The first definition of a label is the one links use.
      if (!definitions.has(referenceKey(string(attrs.label)))) definitions.set(referenceKey(string(attrs.label)), node);
    }
    for (const mark of node.marks ?? []) if (mark.type === "link") {
      const key = `link:${mark.attrs?.href}`; if (!urls.has(key)) { safeNavigation(mark.attrs?.href, false, "document"); urls.add(key); }
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(document);
  const references = options.references ?? {};
  const headings = headingsOf(document, references);
  const anchored = options.tableOfContents === "entries" ? headingsOf(document, references, true) : [];
  const authored = new Set<string>();
  for (const { id } of options.tableOfContents === "entries" ? anchored : headings) {
    if (id && authored.has(id)) options.onDiagnostic?.({ code: "duplicate-id", severity: "warning", message: options.tableOfContents === "entries" ? `Authored heading ID "${id}" is repeated; portable output assigns a unique anchor.` : `Authored heading ID "${id}" is repeated and was preserved.` });
    if (id) authored.add(id);
  }
  // Saved links must bind to written IDs. Navigation headings reserve anchors too,
  // even though they do not become entries in another table of contents.
  const ids = assignLoomaHeadingIds(anchored);
  const headingIds = new WeakMap<JSONContent, string>(anchored.map((heading, index) => [heading.node, ids[index]!]));
  const context = { custom: customHeadings(headings), definitions, references, headings, headingIds, tableOfContents: options.tableOfContents };
  return { type: "document", version: 1, syntax: options.syntax ?? "compatible", body: (document.content ?? []).map((node, index) => { const child = toNode(node, `document.body[${index}]`, context); return child.type === "image" ? { type: "paragraph", children: [child] } : child; }) };
}

interface ReadingContext { definitions: Map<string, Node> }

interface BlockGroup { node: Node; source: Node[] }

// CommonMark ends an HTML block at a blank line, so a disclosure's opening, Markdown body
// and closing can be separate siblings. Keep their source range together while editing one section.
function blockGroups(nodes: Node[]): BlockGroup[] {
  let cursor = 0;
  const read = (inside = false): BlockGroup[] => {
    const groups: BlockGroup[] = [];
    while (cursor < nodes.length) {
      const start = cursor;
      const node = nodes[cursor++]!;
      const fragment = node.type === "html" && node.display === "block" ? node.value?.trim() : undefined;
      if (fragment && /^<\/?details\b/i.test(fragment)) {
        for (const key of Object.keys(node)) if (!["type", "display", "value", "source", "position"].includes(key)) fail(`document.body[${start}]`, `HTML fragment field ${key}`);
      }
      if (inside && fragment && /^<\/details\s*>$/i.test(fragment)) return groups;
      if (fragment && /^<details\b/i.test(fragment) && !/<\/details\s*>/i.test(fragment)) {
        const shell = parse(`${fragment}</details>`, { syntax: "compatible" }).body;
        if (shell.length === 1 && shell[0]!.type === "container" && shell[0]!.subType === "details") {
          const children = read(true);
          groups.push({ node: { ...shell[0]!, body: [...(shell[0]!.body ?? []), ...children.map(group => group.node)] }, source: nodes.slice(start, cursor) });
          continue;
        }
      }
      groups.push({ node, source: [node] });
    }
    // HTML leaves an unclosed section open through the end of its containing content.
    return groups;
  };
  return read();
}

// ProseMirror saves adjacent text with matching marks as one node. Preserve that
// shape for direct adapter consumers too, including text separated by soft breaks.
function joinText(nodes: JSONContent[]): JSONContent[] {
  const result: JSONContent[] = [];
  for (let start = 0; start < nodes.length;) {
    const node = nodes[start]!;
    let end = start + 1;
    if (node.type === "text") {
      const marks = JSON.stringify(node.marks ?? []);
      while (end < nodes.length && nodes[end]!.type === "text" && JSON.stringify(nodes[end]!.marks ?? []) === marks) end++;
    }
    result.push(end === start + 1 ? node : { ...node, text: nodes.slice(start, end).map(child => child.text).join("") });
    start = end;
  }
  return result;
}

function fromNode(node: Node, path: string, context: ReadingContext, marks: NonNullable<JSONContent["marks"]> = []): JSONContent[] {
  const attrs = node.attributes ?? {};
  const allowed = new Set(["type", "id", "attributes", "body", "children", "value", "position", "source", ...(AST_FIELDS[node.type] ?? [])]);
  for (const key of Object.keys(node)) if (!allowed.has(key)) fail(path, `AST field ${key}`);
  if ([node.body, node.children, node.value].filter(value => value !== undefined).length > 1) fail(path, "conflicting content fields");
  const check = (keys: string[] = []) => {
    for (const key of Object.keys(attrs)) if (!keys.includes(key)) fail(path, `attribute ${key}`);
    if (node.id && node.type !== "heading") fail(path, `ID on ${node.type}`);
  };
  const children = () => blockGroups(content(node)).flatMap((group, index) => fromNode(group.node, `${path}.body[${index}]`, context));
  const inline = () => joinText(content(node).flatMap((child, index) => fromNode(child, `${path}.children[${index}]`, context, marks)).map(child => child.type === "image" ? { ...child, type: "loomaInlineImage" } : child));
  const wrap = (type: string, attributes?: Record<string, unknown>): JSONContent[] => [{ type, ...(attributes ? { attrs: attributes } : {}), ...(content(node).length ? { content: children() } : {}) }];
  if (node.type === "linkReference") {
    check();
    const definition = context.definitions.get(referenceKey(node.label ?? ""));
    if (!definition) fail(path, "link reference without a definition");
    const mark = { type: "link", attrs: { href: definition!.url ?? "", ...(typeof definition!.title === "string" ? { title: definition!.title } : {}), reference: node.label, referenceType: node.referenceType ?? "full" } };
    return content(node).flatMap((child, index) => fromNode(child, `${path}.children[${index}]`, context, [...marks, mark]));
  }
  if (REVERSE_MARKS[node.type]) {
    check(node.type === "link" ? ["target", "rel", "class", "ref"] : []);
    if (node.type === "link" && attrs.ref !== undefined) {
      if (typeof attrs.ref !== "string" || !attrs.ref || node.title || attrs.class || content(node).some(child => child.type !== "text" || child.attributes || child.id)) fail(path, "formatted or invalid link reference");
      return [{ type: "loomaReference", attrs: { id: attrs.ref, kind: "link", href: node.url ?? "", label: text(node), target: attrs.target ?? "_self" }, ...(marks.length ? { marks } : {}) }];
    }
    const mark: NonNullable<JSONContent["marks"]>[number] = { type: REVERSE_MARKS[node.type] };
    if (node.type === "link") mark.attrs = { href: node.url ?? "", ...attrs, ...(typeof node.title === "string" ? { title: node.title } : {}) };
    else if (Object.keys(attrs).length) mark.attrs = { ...attrs };
    // Repeating the same emphasis adds no meaning, but ProseMirror rejects duplicate marks.
    const existing = marks.find(candidate => candidate.type === mark.type);
    if (existing && JSON.stringify(existing.attrs) !== JSON.stringify(mark.attrs)) fail(path, "conflicting nested mark attributes");
    return content(node).flatMap((child, index) => fromNode(child, `${path}.children[${index}]`, context, existing ? marks : [...marks, mark]));
  }
  switch (node.type) {
    case "text":
      check(); return node.value ? [{ type: "text", text: node.value, ...(marks.length ? { marks } : {}) }] : [];
    case "paragraph": {
      check();
      const items = content(node);
      if (items.length === 1 && ["image", "html"].includes(items[0]!.type)) return fromNode(items[0]!, `${path}.children[0]`, context);
      return [{ type: "paragraph", ...(items.length ? { content: inline() } : {}) }];
    }
    case "heading": {
      check(["align"]);
      if (attrs.align !== undefined && !isHeadingAlignment(attrs.align)) fail(path, "unsupported heading alignment");
      let body = inline();
      // HTML layout whitespace around a logo is not a line break in its heading.
      if (body.some(child => child.type === "loomaInlineImage") && body.every(child => child.type === "loomaInlineImage" || child.type === "text" && !child.text?.trim())) body = body.filter(child => child.type === "loomaInlineImage");
      return [{ type: "heading", attrs: { level: node.level ?? 1, ...(attrs.align !== undefined ? { align: attrs.align } : {}), ...(node.id ? { id: node.id } : {}) }, ...(body.length ? { content: body } : {}) }];
    }
    case "lineBlock": check(); return wrap("loomaLineBlock");
    case 'group':
    case 'htmlElement': {
      check(node.type === 'group' ? ['dataLoomaFileAttachment', 'dataHref', 'dataName', 'dataSize', 'dataContentType'] : []);
      if (node.display !== 'block' || node.tag !== 'div') return fail(path, 'non-block attachment');
      const file = readFileAttachmentHtml(renderHtml({ type: 'document', version: 1, body: [node] }));
      if (file) return [{ type: 'loomaFileAttachment', attrs: { ...file } }];
      return fail(path, 'HTML other than a supported attachment');
    }
    case "html": {
      check();
      try {
        const file = readFileAttachmentHtml(node.value ?? '');
        if (file) return [{ type: 'loomaFileAttachment', attrs: { ...file } }];
        const image = readPictureHtml(node.value ?? "");
        if (image) return [{ type: "image", attrs: image, ...(marks.length ? { marks } : {}) }];
      } catch (error) { fail(path, String(error)); }
      return fail(path, "HTML other than a supported picture");
    }
    case "break": check(); return [{ type: "hardBreak", ...(marks.length ? { marks } : {}) }];
    case "softBreak": check(); return [{ type: "text", text: "\n", ...(marks.length ? { marks } : {}) }];
    case "horizontalRule": check(); return [{ type: "horizontalRule" }];
    case "blockquote": check(); return wrap("blockquote");
    case "list": check(); return [{ type: node.children?.some(child => child.checked !== undefined) ? "taskList" : node.ordered ? "orderedList" : "bulletList", ...(node.ordered ? { attrs: { start: node.start ?? 1 } } : {}), content: children() }];
    case "listItem": {
      check();
      const body = children();
      // List commands address an item's leading paragraph even when the source starts with a quote.
      if (body[0]?.type !== "paragraph") body.unshift({ type: "paragraph" });
      return [{ type: node.checked !== undefined ? "taskItem" : "listItem", ...(node.checked !== undefined ? { attrs: { checked: node.checked } } : {}), content: body }];
    }
    case "math": case "code": {
      check(Object.keys(attrs));
      // Display math edits as a `math` code block, whose information is a math fence's.
      const language = node.type === "math" ? "math" : node.language;
      const opening = stringify({ type: "document", version: 1, body: [{ ...node, type: "code", value: "", ...(language ? { language } : {}) }] }).split("\n")[0] ?? "";
      const information = opening.replace(/^`+|^~+/, "");
      const meta = information.slice(language?.length ?? 0).trim();
      return [{ type: "codeBlock", attrs: { language: language ?? null, ...(meta ? { meta } : {}) }, ...(node.value ? { content: [{ type: "text", text: node.value }] } : {}) }];
    }

    case "image": {
      check(["width", "height", "placement", "responsive"]);
      if (attrs.placement !== undefined && !["block", "center", "wrap-left", "wrap-right"].includes(String(attrs.placement))) fail(path, "unsupported image placement");
      if (attrs.responsive !== undefined && typeof attrs.responsive !== "boolean") fail(path, "nonboolean responsive flag");
      const result: Record<string, unknown> = { src: node.url ?? "", alt: node.alt ?? "", title: typeof node.title === "string" ? node.title : null };
      for (const key of ["width", "height"]) if (attrs[key] !== undefined) {
        const value = Number(attrs[key]); if (!Number.isFinite(value) || value <= 0) fail(path, `image ${key}`); result[key] = value;
      }
      for (const key of ["placement", "responsive"]) if (attrs[key] !== undefined) result[key] = attrs[key];
      return [{ type: "image", attrs: result, ...(marks.length ? { marks } : {}) }];
    }
    case "footnoteReference": check(); return [{ type: "loomaFootnoteReference", attrs: { label: node.label ?? "" }, ...(marks.length ? { marks } : {}) }];
    case "footnoteDefinition": check(); return [{ type: "loomaFootnote", attrs: { label: node.label ?? "" }, content: content(node).length ? children() : [{ type: "paragraph" }] }];
    case "definition": check(); return [{ type: "loomaLinkDefinition", attrs: { label: node.label ?? "", href: node.url ?? "", title: typeof node.title === "string" ? node.title : null } }];
    case "inline":
      if (node.children?.some(child => child.type !== "text" || child.id || child.attributes)) fail(path, "formatted inline label");
      if (node.subType === "mention") {
        check();
        return [{ type: "mention", attrs: { id: node.ref ?? null, label: text(node) }, ...(marks.length ? { marks } : {}) }];
      }
      if (node.subType === "chip") {
        check(["tone"]);
        if (attrs.tone !== undefined && !(LOOMA_CHIP_TONES as readonly unknown[]).includes(attrs.tone)) fail(path, "unsupported chip tone");
        return [{ type: "loomaChip", attrs: { label: text(node), color: attrs.tone ?? "neutral" }, ...(marks.length ? { marks } : {}) }];
      }
      return fail(path, `inline type ${node.subType}`);
    case "leaf": {
      if (node.subType !== "toc") return fail(path, `leaf type ${node.subType}`);
      check(["depth", "format"]);
      return [{ type: "loomaTableOfContents", attrs: tocSettings(attrs, path) }];
    }
    case "container": {
      const label = node.subType === "figure" ? "" : plainTitle(node.title, `${path}.title`);
      const tone = (LOOMA_CALLOUT_TONES as readonly string[]).includes(node.subType ?? "") ? node.subType : LOOMA_CALLOUT_TONE_ALIASES[node.subType ?? ""];
      if (node.subType === "details") {
        check(["open"]);
        if (attrs.open !== undefined && typeof attrs.open !== "boolean") fail(path, "nonboolean disclosure flag");
        const body = children();
        return [{ type: "loomaExpand", attrs: { summary: label || "Details", open: attrs.open === true }, content: body.length ? body : [{ type: "paragraph" }] }];
      }
      if (tone) { check(); return wrap("loomaCallout", { tone, heading: label }); }
      if (node.subType === "tabs") {
        check(["group", "default", "queryString", "lazy"]);
        for (const key of ["group", "default", "queryString"]) {
          if (attrs[key] !== undefined && typeof attrs[key] !== "string") fail(path, `nonstring tab ${key}`);
        }
        if (attrs.lazy !== undefined && typeof attrs.lazy !== "boolean") fail(path, "nonboolean tab lazy flag");
        if (node.title) fail(path, "tab-group title");
        return wrap("loomaTabs", {
          group: attrs.group ?? "", codeGroup: false,
          ...(attrs.default !== undefined ? { defaultValue: attrs.default } : {}),
          ...(attrs.queryString !== undefined ? { queryString: attrs.queryString } : {}),
          ...(attrs.lazy !== undefined ? { lazy: attrs.lazy } : {}),
        });
      }
      if (node.subType === "code-group") {
        check(["group"]);
        if (attrs.group !== undefined && typeof attrs.group !== "string") fail(path, "nonstring tab group");
        if (node.title || !node.body?.length || node.body.some(child => child.type !== "code")) fail(path, "code group other than fences");
        return [{ type: "loomaTabs", attrs: { group: attrs.group ?? "code-group", codeGroup: true }, content: node.body!.map((code, index) => (
          { type: "loomaTab", attrs: { label: codeLabel(code) }, content: fromNode(code, `${path}.body[${index}]`, context) })) }];
      }
      if (node.subType === "tab") {
        check(["value"]);
        if (attrs.value !== undefined && typeof attrs.value !== "string") fail(path, "nonstring tab value");
        return wrap("loomaTab", { label, ...(attrs.value !== undefined ? { value: attrs.value } : {}) });
      }
      if (node.subType === "figure") {
        check();
        const only = node.body?.[0];
        const image = only?.type === "paragraph" && !only.id && !only.attributes && content(only).length === 1 ? content(only)[0] : only;
        if (node.body?.length !== 1 || image?.type !== "image") fail(path, "figure body other than one image");
        return [{ type: "loomaFigure", content: [...children(), { type: "loomaFigcaption", ...(typeof node.title === "object" && content(node.title).length ? { content: content(node.title).flatMap((child, index) => fromNode(child, `${path}.title[${index}]`, context)) } : {}) }] }];
      }
      if (node.subType === "toc") {
        check(["depth", "format"]);
        if (node.title) fail(path, "table-of-contents title");
        return wrap("loomaTableOfContents", tocSettings(attrs, path));
      }
      return fail(path, `container type ${node.subType}`);
    }
    case "table": {
      check(); if (node.title) fail(path, "table caption");
      if (!node.align) return wrap("table");
      let column = 0;
      const rows = (node.children ?? []).map(row => { column = 0; return { ...row, children: row.children?.map(cell => {
        const align = node.align?.[column]; column += cell.colSpan ?? 1;
        return { ...cell, ...(align && !cell.attributes?.textAlign ? { attributes: { ...cell.attributes, textAlign: ALIGN[align]! } } : {}) };
      }) }; });
      return [{ type: "table", content: rows.flatMap((row, index) => fromNode(row, `${path}.children[${index}]`, context)) }];
    }
    case "tableRow": check(); return wrap("tableRow");
    case "tableCell": {
      check(["columnWidths", "textAlign", "backgroundColor", "style"]);
      const style = cellStyle(attrs.style, path);
      const textAlign = attrs.textAlign ?? style["text-align"];
      const backgroundColor = attrs.backgroundColor ?? style["background-color"];
      if (textAlign !== undefined && !ALIGN[String(textAlign)]) fail(path, "unsupported table alignment");
      if (backgroundColor !== undefined) safeBackground(backgroundColor, path);
      if (attrs.columnWidths !== undefined && (typeof attrs.columnWidths !== "string" || !/^\d+(?:,\d+)*$/.test(attrs.columnWidths))) fail(path, "column widths");
      const widths = typeof attrs.columnWidths === "string" ? attrs.columnWidths.split(",").map(Number) : null;
      if (widths?.some(value => !Number.isFinite(value) || value < 0)) fail(path, "column widths");
      return [{ type: node.header ? "tableHeader" : "tableCell", attrs: { colspan: node.colSpan ?? 1, rowspan: node.rowSpan ?? 1, colwidth: widths, textAlign: textAlign === undefined ? null : ALIGN[String(textAlign)], backgroundColor: backgroundColor ?? null }, content: node.body ? children() : [{ type: "paragraph", ...(content(node).length ? { content: inline() } : {}) }] }];
    }
    default: return fail(path, `AST type ${node.type}`);
  }
}

function tocSettings(attrs: Attributes, path: string) {
  const depth = Number(attrs.depth ?? 3); const format = attrs.format ?? "plain";
  if (![1, 2, 3].includes(depth) || !["plain", "bulleted", "numbered"].includes(String(format))) fail(path, "table-of-contents settings");
  return { depth, format };
}

// An HTML cell's `style`: the editor keeps its alignment and background, and nothing else.
function cellStyle(style: unknown, path: string): Record<string, string> {
  if (style === undefined) return {};
  if (typeof style !== "string") return fail(path, "nonstring cell style");
  const declarations: Record<string, string> = {};
  for (const declaration of style.split(";").map(part => part.trim()).filter(Boolean)) {
    const [, name, value] = /^(text-align|background-color)\s*:\s*(.+)$/i.exec(declaration) ?? [];
    if (!name) fail(path, `cell style ${declaration}`);
    declarations[name!.toLowerCase()] = value!.trim();
  }
  return declarations;
}

// The editor blocks each top-level block reads as, with every heading's anchor: an authored ID, or
// the one its text derives.
function readBlocks(document: Document): { blocks: JSONContent[][]; groups: BlockGroup[] } {
  const definitions = new Map<string, Node>();
  const collect = (node: Node) => {
    if (node.type === "definition" && !definitions.has(referenceKey(node.label ?? ""))) definitions.set(referenceKey(node.label ?? ""), node);
    for (const child of node.body ?? node.children ?? []) collect(child);
  };
  const groups = blockGroups(document.body);
  for (const group of groups) collect(group.node);
  const blocks = groups.map((group, index) => fromNode(group.node, `document.body[${index}]`, { definitions }));
  const headings = headingsOf({ type: "doc", content: blocks.flat() }, {});
  assignLoomaHeadingIds(headings).forEach((id, index) => { headings[index]!.node.attrs!.id ??= id; });
  return { blocks, groups };
}

/**
 * Maps supported Expressive Markdown content into the Looma editor's saved JSON shape.
 * @contract The editor schema cannot represent arbitrary format extensions; unsupported meanings fail
 * explicitly. A heading without an authored ID gets the anchor its text derives.
 */
export function expressmarkToEditorDocument(document: Document): JSONContent {
  if (document.type !== "document" || document.version !== 1) fail("document", "unsupported document version");
  if (document.title || document.id || Object.keys(document.metadata ?? {}).length || Object.keys(document.attributes ?? {}).length) fail("document", "document metadata (store it alongside editor content)");
  try { stringify(document); }
  catch (error) { fail("document", `invalid Expressive Markdown AST (${error instanceof Error ? error.message : "conversion failed"})`); }
  // Validate only values this adapter interprets as native CSS/navigation.
  // Unknown inert extension strings remain an unsupported-feature concern.
  const colors = new Set<unknown>(); const urls = new Set<string>();
  const visit = (node: Node) => {
    if (node.type === "tableCell" && node.attributes?.backgroundColor !== undefined && !colors.has(node.attributes.backgroundColor)) {
      safeBackground(node.attributes.backgroundColor, "document"); colors.add(node.attributes.backgroundColor);
    }
    if (node.type === "link" || node.type === "image" || node.type === "definition") {
      const key = `${node.type === "image" ? "image" : "link"}:${node.url}`;
      if (!urls.has(key)) { safeNavigation(node.url, node.type === "image", "document"); urls.add(key); }
    }
    for (const child of node.body ?? node.children ?? []) visit(child);
    if (typeof node.title === "object") visit(node.title);
  };
  visit(document);
  return { type: "doc", content: readBlocks(document).blocks.flat() };
}

// Copies the spellings an edited block's predecessor recorded onto it, wherever both hold a node of
// the same kind; expressmark writes each one only while it still reads as the node.
function respell(node: Node, original: Node): Node {
  if (node.type !== original.type || node.subType !== original.subType) return node;
  const result: Node = { ...node };
  if (original.source && !result.source) result.source = original.source;
  if (original.spelling && !result.spelling) result.spelling = original.spelling;
  if (original.titleSpelling && !result.titleSpelling) result.titleSpelling = original.titleSpelling;
  if (original.tight === false && result.tight) result.tight = false;
  for (const slot of ["body", "children"] as const) {
    const before = original[slot];
    if (result[slot] && before) result[slot] = result[slot]!.map((child, index) => before[index] ? respell(child, before[index]!) : child);
  }
  if (typeof result.title === "object" && typeof original.title === "object") result.title = respell(result.title, original.title);
  return result;
}

// The written document: each block the editor still holds as it read it is the parsed block itself,
// which expressmark writes from the source with the source's spacing, and every other block is new.
function keepAuthored(source: Document, edited: Document, options: EditorMarkdownConversionOptions): Document {
  const { blocks: read, groups } = readBlocks(source);
  const own = editorDocumentToExpressmark({ type: "doc", content: read.flat() }, { ...options, onDiagnostic: undefined }).body.map(node => JSON.stringify(node));
  let offset = 0;
  const keys = read.map(blocks => own.slice(offset, offset += blocks.length));
  const current = edited.body.map(node => JSON.stringify(node));
  const body: Node[] = [];
  let used = -1;
  // ponytail: a linear search for each block's next match; documents of many thousands of edited
  // blocks would want an index of the keys.
  for (let index = 0; index < current.length;) {
    const found = keys.findIndex((key, block) => block > used && key.length > 0 && key.every((value, at) => current[index + at] === value));
    if (found >= 0) {
      const original = groups[found]!.node;
      // Original spellings must not restore placeholders or omit the IDs a portable export pins.
      const pinsTargets = options.tableOfContents === "entries" && findNode(original, node => node.type === "heading" || (node.type === "leaf" && node.subType === "toc"));
      // Native heading images have already resolved HTML layout whitespace. Reusing the raw
      // HTML heading after profile normalization could write those newlines as separate blocks.
      const projectedHeading = original.type === "heading" && findNode(original, node => node.type === "html");
      if (pinsTargets || projectedHeading) body.push(...edited.body.slice(index, index + keys[found]!.length).map(node => respell(node, original)));
      else body.push(...groups[found]!.source);
      index += keys[found]!.length;
      used = found;
      continue;
    }
    const replaced = groups[used + 1]?.node;
    body.push(replaced ? respell(edited.body[index]!, replaced) : edited.body[index]!);
    index++;
  }
  return { ...source, body };
}

/**
 * Writes an editor document using Expressmark's shared parser/writer and safe HTML policy.
 * @contract With `original`, an unedited document is written back byte for byte, and an edit
 * leaves the source of every other block, the front matter and the spacing between them alone.
 * Portable entries deliberately expand placeholders and pin heading IDs even with `original`.
 * @failure Unsupported editor data raises EditorMarkdownConversionError before any input is changed.
 */
export function editorDocumentToMarkdown(document: JSONContent, options: EditorMarkdownConversionOptions = {}): string {
  const conversion = { syntax: "compatible" as const, ...options };
  const edited = editorDocumentToExpressmark(document, conversion);
  return stringify(conversion.original === undefined ? edited : keepAuthored(parse(conversion.original, conversion), edited, conversion), conversion);
}

/**
 * Serializes the current editor, including its current display cache.
 * @failure Unsupported content throws EditorMarkdownConversionError without changing the document.
 */
export function editorToMarkdown(editor: Editor, options: EditorMarkdownConversionOptions = {}): string {
  return editorDocumentToMarkdown(editor.getJSON(), { ...options, references: getReferenceDisplay(editor) });
}

/**
 * Parses Expressive Markdown into editable JSON for the supported editor schema.
 * @contract Front matter stays in the Markdown: pass the Markdown as `original` when writing to keep it.
 * @failure Unsupported content stops conversion instead of being silently flattened.
 */
export function markdownToEditorDocument(markdown: string, options: ConversionOptions = {}): JSONContent {
  const document = parse(markdown, { syntax: "compatible", ...options });
  delete document.title; delete document.id; delete document.metadata;
  return expressmarkToEditorDocument(document);
}

/**
 * Relates exact positions in the current Markdown to the matching live editor document.
 * @contract Maps literal prose and headings, including separate italic and bold runs within a block.
 * A range can span consecutive verified paragraphs, with exact endpoints in their text.
 * A nonempty editor range uses its inner boundaries.
 * A collapsed editor position with multiple source boundaries requires an explicit affinity.
 * @failure Unproven or unsupported locations return undefined rather than a guessed offset.
 */
export function mapEditorMarkdownPositions(markdown: string, editorDocument: EditorNode,
  options: ConversionOptions = {}): EditorMarkdownPositionMap {
  const source = parse(markdown, { syntax: "compatible", ...options });
  try {
    return mapProseSourcePositions(markdown, source, editorDocument, readBlocks(source));
  } catch (error) {
    if (!(error instanceof EditorMarkdownConversionError)) throw error;
    return mapProseSourcePositions(markdown, source, editorDocument);
  }
}
