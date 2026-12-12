import { describe, expect, it } from "vitest";
import { headingAnchors, parse } from "expressmark";
import { renderHtml } from "expressmark/render";
import { editorDocumentToExpressmark, expressmarkToEditorDocument, editorDocumentToMarkdown, markdownToEditorDocument } from "../src/editor/expressmark";
import { fileAttachmentSize } from '../src/editor/extensions/file-attachment';

it.each([[0, '0 B'], [999, '999 B'], [1000, '1 KB'], [1100, '1.1 KB'], [999949, '999.9 KB'], [999950, '1 MB'], [1_100_000, '1.1 MB'], [1_100_000_000, '1.1 GB'], [1_100_000_000_000, '1.1 TB'], [1_100_000_000_000_000, '1.1 PB']])('formats %s bytes as %s', (bytes, label) => {
  expect(fileAttachmentSize(Number(bytes))).toBe(label);
});

it('preserves an attachment block and surrounding writing through portable Markdown', () => {
  const document = { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Review the attached report.' }] },
    { type: 'loomaFileAttachment', attrs: { href: './assets/report.pdf', name: 'Report & notes.pdf', size: 24576, contentType: 'application/pdf' } },
    { type: 'paragraph', content: [{ type: 'text', text: 'Keep the original notes here.' }] },
  ] };
  for (const options of [{}, { syntax: 'compatible' as const }]) {
    const markdown = editorDocumentToMarkdown(document, options);
    expect(markdown).toContain('./assets/report.pdf');
    expect(markdownToEditorDocument(markdown)).toEqual(document);
  }
});

it('refuses an attachment block with an executable navigation URL', () => {
  expect(() => editorDocumentToMarkdown({ type: 'doc', content: [{ type: 'loomaFileAttachment', attrs: { href: 'javascript:alert(1)', name: 'Report.pdf', size: 24, contentType: 'application/pdf' } }] })).toThrow();
});

describe("Expressive Markdown editor documents", () => {
  it("joins adjacent text and soft breaks into the editor's saved text shape", () => {
    const source = { type: "document" as const, version: 1 as const, body: [{ type: "paragraph" as const, children: [
      { type: "text" as const, value: "First" }, { type: "softBreak" as const }, { type: "text" as const, value: "second" },
      { type: "strong" as const, children: [{ type: "text" as const, value: "bold" }, { type: "softBreak" as const }, { type: "text" as const, value: "line" }] },
      { type: "strong" as const, children: [{ type: "text" as const, value: " end" }] },
      { type: "inlineMath" as const, value: "x" }, { type: "text" as const, value: "After" },
    ] }] };
    const before = structuredClone(source);
    expect(expressmarkToEditorDocument(source)).toEqual({ type: "doc", content: [{ type: "paragraph", content: [
      { type: "text", text: "First\nsecond" }, { type: "text", text: "bold\nline end", marks: [{ type: "bold" }] },
      { type: "text", text: "x", marks: [{ type: "loomaMath" }] }, { type: "text", text: "After" },
    ] }] });
    expect(source).toEqual(before);
  });

  it("keeps different link attributes and hard breaks separate while joining matching text", () => {
    const link = (url: string, value: string) => ({ type: "link" as const, url, children: [{ type: "text" as const, value }] });
    const restored = expressmarkToEditorDocument({ type: "document", version: 1, body: [{ type: "paragraph", children: [
      link("./first.md", "One"), link("./first.md", " two"), link("./second.md", "Three"), { type: "break" },
      { type: "text", value: "Last" }, { type: "text", value: " line" },
    ] }] });
    expect(restored).toEqual({ type: "doc", content: [{ type: "paragraph", content: [
      { type: "text", text: "One two", marks: [{ type: "link", attrs: { href: "./first.md" } }] },
      { type: "text", text: "Three", marks: [{ type: "link", attrs: { href: "./second.md" } }] },
      { type: "hardBreak" }, { type: "text", text: "Last line" },
    ] }] });
  });

  it.each(["\nend", "end\n"])("preserves literal boundary newlines beside formatted text in a list: %j", text => {
    const document = { type: "doc", content: [{ type: "bulletList", content: [{ type: "listItem", content: [
      { type: "paragraph", content: [{ type: "text", text: "Label:", marks: [{ type: "bold" }] }, { type: "text", text }] },
    ] }] }] };
    expect(markdownToEditorDocument(editorDocumentToMarkdown(document))).toEqual(document);
  });

  it.each(["left", "center", "right", "justify"])("preserves explicit heading alignment %s through portable Markdown", align => {
    const document = { type: "doc", content: [{ type: "heading", attrs: { level: 2, align }, content: [{ type: "text", text: "Aligned heading" }] }] };
    const ast = editorDocumentToExpressmark(document);
    expect(ast.body[0]?.attributes).toEqual({ align });
    const restored = markdownToEditorDocument(editorDocumentToMarkdown(document));
    expect(restored.content?.[0]?.attrs?.align).toBe(align);
    expect(editorDocumentToExpressmark(restored)).toEqual(ast);
  });

  it("refuses unknown heading alignment instead of silently dropping it", () => {
    expect(() => editorDocumentToMarkdown({ type: "doc", content: [{ type: "heading", attrs: { level: 1, align: "center; color:red" } }] })).toThrow("heading alignment");
    expect(() => expressmarkToEditorDocument({ type: "document", version: 1, body: [{ type: "heading", level: 1, value: "Heading", attributes: { align: "diagonal" } }] })).toThrow("heading alignment");
  });

  it.each([false, true])("keeps a linked inline image through Markdown with responsive sources=%s", responsive => {
    const image = { type: "loomaInlineImage", attrs: { src: "https://images.example.test/fallback.png", alt: "Architecture", width: 96, height: 48,
      ...(responsive ? { sources: [{ srcset: "https://images.example.test/dark.png 1x, https://images.example.test/large.png 2x", media: "(prefers-color-scheme: dark)" }] } : {}) },
      marks: [{ type: "link", attrs: { href: "../architecture.md#diagram" } }] };
    const document = { type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Before " }, image, { type: "text", text: " after" }] }] };
    const before = structuredClone(document), ast = editorDocumentToExpressmark(document);
    const markdown = editorDocumentToMarkdown(document), restored = markdownToEditorDocument(markdown);
    expect(markdown).toContain("](../architecture.md#diagram)");
    expect(restored.content?.[0]?.content?.[1]).toMatchObject({ type: "loomaInlineImage", marks: [{ type: "link", attrs: { href: "../architecture.md#diagram" } }] });
    expect(editorDocumentToExpressmark(restored)).toEqual(ast);
    expect(document).toEqual(before);
  });
  it("exports literal punctuation without unnecessary escapes and retains its meaning", () => {
    const literal = "Range [-1, 1]; array[index]; user_id; a@word; a@[Ada]; (@ada).";
    const document = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: literal }] }] };
    const markdown = editorDocumentToMarkdown(document);
    expect(markdown.trim()).toBe(literal);
    expect(markdownToEditorDocument(markdown)).toEqual(document);

    const syntax = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "**literal** @ada [label](./file.md)" }] }] };
    expect(markdownToEditorDocument(editorDocumentToMarkdown(syntax))).toEqual(syntax);
  });

  it("keeps rich semantic content in independent AST fields without a browser", () => {
    const content = { type: "doc", content: [
      { type: "loomaCallout", attrs: { tone: "warning", heading: "Read first" }, content: [
        { type: "paragraph", content: [
          { type: "text", text: "Hello ", marks: [{ type: "bold" }] },
          { type: "mention", attrs: { id: "user-123", label: "Ada" } },
          { type: "loomaChip", attrs: { label: "Ready", color: "green" } },
        ] },
      ] },
    ] };
    const ast = editorDocumentToExpressmark(content);
    expect(ast).toMatchObject({ type: "document", version: 1, body: [{
      type: "container", subType: "warning", title: { type: "title", value: "Read first" },
      body: [{ type: "paragraph", children: [
        { type: "strong", value: "Hello " },
        { type: "inline", subType: "mention", value: "Ada", ref: "user-123" },
        { type: "inline", subType: "chip", value: "Ready", attributes: { tone: "green" } },
      ] }],
    }] });
    expect(expressmarkToEditorDocument(ast)).toEqual(content);
    expect(editorDocumentToExpressmark(markdownToEditorDocument(editorDocumentToMarkdown(content)))).toEqual(ast);
  });

  it("refuses unsupported editor content and names its location", () => {
    expect(() => editorDocumentToExpressmark({ type: "doc", content: [{ type: "diagram", attrs: { source: "retain me" } }] }))
      .toThrow(/diagram.*body\[0\]/);
    expect(() => editorDocumentToExpressmark({ type: "doc", content: [{ type: "paragraph", attrs: { unknownFormatting: "keep" } }] }))
      .toThrow(/unknownFormatting/);
  });

  it("preserves structural spans, rich cells, and authored cell presentation", () => {
    const ast = editorDocumentToExpressmark({ type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [{
      type: "tableHeader", attrs: { colspan: 2, rowspan: 1, colwidth: [100, 120], textAlign: "center", backgroundColor: "#ffeeaa" },
      content: [{ type: "paragraph", content: [{ type: "text", text: "Release" }] }],
    }] }] }] });
    expect(ast.body[0]?.children?.[0]?.children?.[0]).toMatchObject({ type: "tableCell", colSpan: 2, header: true, attributes: { columnWidths: "100,120", textAlign: "center", backgroundColor: "#ffeeaa" } });
    expect(expressmarkToEditorDocument(ast).content?.[0]?.content?.[0]?.content?.[0]?.attrs?.colwidth).toEqual([100, 120]);
  });
});

it("keeps a table of contents where it is written, with its settings, and lets readers build its entries", () => {
  const editor = { type: "doc", content: [
    { type: "loomaTableOfContents", attrs: { depth: 2, format: "bulleted" } },
    { type: "heading", attrs: { level: 2, id: "start-here" }, content: [{ type: "text", text: "Start here" }] },
  ] };
  expect(editorDocumentToExpressmark(editor).body).toEqual([
    { type: "leaf", subType: "toc", attributes: { depth: "2", format: "bulleted" } },
    { type: "heading", level: 2, value: "Start here" },
  ]);
  expect(editorDocumentToMarkdown(editor)).toBe('::toc {depth="2" format="bulleted"}\n\n## Start here\n');
  expect(markdownToEditorDocument(editorDocumentToMarkdown(editor))).toEqual(editor);
});

it("keeps authored TOC navigation instead of replacing it with generated links", () => {
  const ast = { type: "document" as const, version: 1 as const, syntax: "compatible" as const, body: [{ type: "container", subType: "toc", attributes: { depth: "2", format: "bulleted" }, body: [{ type: "paragraph", children: [{ type: "link", url: "/other-page", value: "Read next" }] }] }] };
  expect(editorDocumentToExpressmark(expressmarkToEditorDocument(ast))).toEqual(ast);
});

it("writes and reads the shared syntax through the actual converter", () => {
  const source = '::: warning [Deploy carefully]\n\nThanks, @[Ada]#user-123 and :chip[Ready]{tone=green}.\n\n:::\n';
  const editor = markdownToEditorDocument(source);
  const markdown = editorDocumentToMarkdown(editor);
  expect(markdown).toContain("::: warning [Deploy carefully]");
  expect(markdown).toContain("#user-123");
  expect(editorDocumentToExpressmark(markdownToEditorDocument(markdown))).toEqual(editorDocumentToExpressmark(editor));
});

it("preserves authored empty paragraphs through Markdown", () => {
  const editor = { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "Before" }] },
    { type: "paragraph" },
    { type: "paragraph", content: [{ type: "text", text: "After" }] },
  ] };
  expect(editorDocumentToExpressmark(markdownToEditorDocument(editorDocumentToMarkdown(editor))))
    .toEqual(editorDocumentToExpressmark(editor));
});

it("keeps code title and presentation attributes in the existing fence metadata", () => {
  const source = '```ts {title="deploy.ts" & highlight=1,3-4 & show-line-numbers}\nconst one = 1;\nconst two = 2;\nconst three = 3;\nconst four = 4;\n```\n';
  const editor = markdownToEditorDocument(source);
  expect(editor.content?.[0]?.attrs?.meta).toContain("show-line-numbers");
  expect(editorDocumentToExpressmark(editor).body[0]).toMatchObject({ type: "code", title: "deploy.ts", attributes: { highlight: "1,3-4", showLineNumbers: true } });
});

it.each(["1,3-4", "1,3-999999999999999999999"])("translates saved legacy code presentation without expanding range %s", highlight => {
  const editor = { type: "doc", content: [{ type: "codeBlock", attrs: { language: "ts", meta: `title="deploy.ts" {${highlight}} :line-numbers` }, content: [{ type: "text", text: "const one = 1;" }] }] };
  const ast = editorDocumentToExpressmark(editor);
  expect(ast.body[0]).toMatchObject({ type: "code", title: "deploy.ts", attributes: { highlight, showLineNumbers: true } });
  expect(ast.body[0]?.meta).toBeUndefined();
  const markdown = editorDocumentToMarkdown(editor);
  expect(markdown).toContain('title="deploy.ts"');
  expect(markdown).toContain(`highlight="${highlight}"`);
  expect(markdown).toContain("show-line-numbers");
  expect(markdown).not.toMatch(/:line-numbers|\{1,3-/);
  expect(editorDocumentToExpressmark(markdownToEditorDocument(markdown))).toEqual(ast);
});

it("preserves unknown code metadata and keeps default editor code notation literal", () => {
  const value = 'a // [!code highlight:999999999999999999]\nb // [\\!code highlight]';
  const editor = { type: "doc", content: [{ type: "codeBlock", attrs: { language: "ts", meta: 'title="deploy.ts" :no-line-numbers custom="keep {1} :line-numbers"' }, content: [{ type: "text", text: value }] }] };
  const ast = editorDocumentToExpressmark(editor);
  expect(ast.body[0]).toMatchObject({ type: "code", title: "deploy.ts", attributes: { showLineNumbers: false }, meta: 'custom="keep {1} :line-numbers"', value });
  expect(editorDocumentToExpressmark(markdownToEditorDocument(editorDocumentToMarkdown(editor)))).toEqual(ast);
  expect(editor.content[0]?.content[0]?.text).toBe(value);
});

it("removes unsafe HTML through the shared parser rather than storing it in editor content", () => {
  const editor = markdownToEditorDocument('<script>runSomething()</script>\n\nSafe text.');
  expect(editorDocumentToMarkdown(editor)).not.toMatch(/script|runSomething/);
  expect(editorDocumentToMarkdown(editor)).toContain("Safe text.");
});

it("preserves marks applied to inline chips and mentions", () => {
  const editor = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "loomaChip", attrs: { label: "Ready", color: "green" }, marks: [{ type: "bold" }] },
    { type: "mention", attrs: { id: "user-123", label: "Ada" }, marks: [{ type: "italic" }] },
  ] }] };
  expect(markdownToEditorDocument(editorDocumentToMarkdown(editor))).toEqual(editor);
});

it("preserves an explicit hard break between formatted runs", () => {
  const editor = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "First", marks: [{ type: "bold" }] }, { type: "hardBreak" }, { type: "text", text: "Second" },
  ] }] };
  expect(editorDocumentToExpressmark(markdownToEditorDocument(editorDocumentToMarkdown(editor)))).toEqual(editorDocumentToExpressmark(editor));
});

it.each(["note", "tip", "info", "important", "warning", "danger"])("keeps the existing editor callout tone %s", tone => {
  const editor = { type: "doc", content: [{ type: "loomaCallout", attrs: { tone, heading: "Keep this meaning" }, content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }] }] };
  expect(markdownToEditorDocument(editorDocumentToMarkdown(editor))).toEqual(editor);
});

it('rejects supplied AST URLs and CSS values that the safe HTML policy would discard', () => {
  expect(() => expressmarkToEditorDocument({ type: 'document', version: 1, body: [{ type: 'paragraph', children: [{ type: 'link', url: 'javascript:alert(1)', value: 'Click' }] }] })).toThrow(/navigation URL/)
  expect(() => expressmarkToEditorDocument({ type: 'document', version: 1, body: [{ type: 'table', children: [{ type: 'tableRow', children: [{ type: 'tableCell', value: 'Cell', attributes: { backgroundColor: 'red;position:fixed' } }] }] }] })).toThrow(/table background/)
  expect(() => expressmarkToEditorDocument({ type: 'document', version: 1, body: [{ type: 'table', children: [{ type: 'tableRow', children: [{ type: 'tableCell', value: 'Cell', attributes: { backgroundColor: 'url(https://example.com/pixel)' } }] }] }] })).toThrow(/table background/)
})

it('preserves duplicate authored IDs', () => {
  const diagnostics: string[] = []
  const editor = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2, id: 'same' }, content: [{ type: 'text', text: 'First' }] },
    { type: 'heading', attrs: { level: 2, id: 'same' }, content: [{ type: 'text', text: 'Second' }] },
  ] }
  const ast = editorDocumentToExpressmark(editor, { onDiagnostic: diagnostic => diagnostics.push(diagnostic.code) })
  expect(ast.body.map(node => node.id)).toEqual(['same', 'same'])
  expect(diagnostics).toContain('duplicate-id')
})

it('writes only the heading IDs a reader would not derive from the text', () => {
  const editor = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2, id: 'same' }, content: [{ type: 'text', text: 'Custom' }] },
    { type: 'heading', attrs: { level: 2, id: 'same-1' }, content: [{ type: 'text', text: 'Same' }] },
    { type: 'heading', attrs: { level: 2, id: 'same-2' }, content: [{ type: 'text', text: 'Same' }] },
  ] }
  expect(editorDocumentToExpressmark(editor).body.map(node => node.id)).toEqual(['same', undefined, undefined])
  expect(markdownToEditorDocument(editorDocumentToMarkdown(editor))).toEqual(editor)
})

it('rejects colored highlights that the default schema cannot preserve', () => {
  expect(() => editorDocumentToExpressmark({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Marked', marks: [{ type: 'highlight', attrs: { color: 'red;position:fixed' } }] }] }] })).toThrow(/colored highlight/)
  expect(() => expressmarkToEditorDocument({ type: 'document', version: 1, body: [{ type: 'paragraph', children: [{ type: 'highlight', value: 'Marked', attributes: { color: 'red' } }] }] })).toThrow(/color/)
})


it("can export self-contained TOC entries without changing native content or the default", () => {
  const editor = { type: "doc", content: [
    { type: "loomaTableOfContents", attrs: { depth: 2, format: "numbered" } },
    { type: "heading", attrs: { level: 1, id: "intro" }, content: [{ type: "text", text: "Introduction" }] },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Résumé" }] },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Résumé" }] },
    { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Hidden" }] },
  ] };
  const before = JSON.stringify(editor);
  expect(editorDocumentToExpressmark(editor).body[0]?.type).toBe("leaf");
  const written = editorDocumentToMarkdown(editor, { tableOfContents: "entries" });
  expect(written).toContain("::: toc");
  expect(written).toContain("#intro");
  expect(written).toContain("#résumé");
  expect(written).toContain("#résumé-1");
  const toc = editorDocumentToExpressmark(editor, { tableOfContents: "entries" }).body[0]!;
  expect(toc.body?.[0]).toMatchObject({ type: "list", ordered: true });
  expect(JSON.stringify(toc)).not.toContain("Hidden");
  expect(JSON.stringify(editor)).toBe(before);
  const imported = markdownToEditorDocument(written);
  imported.content![1]!.content![0]!.text = "Changed heading";
  expect(editorDocumentToMarkdown(imported, { tableOfContents: "entries" })).toContain("Introduction");
  expect(editorDocumentToMarkdown(editor, { original: editorDocumentToMarkdown(editor), tableOfContents: "entries" })).toContain("::: toc");
});

it("exports empty automatic TOCs and excludes headings inside authored navigation", () => {
  const editor = { type: "doc", content: [
    { type: "loomaTableOfContents", content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Navigation" }] }] },
    { type: "loomaTableOfContents" },
  ] };
  const ast = editorDocumentToExpressmark(editor, { tableOfContents: "entries" });
  expect(ast.body[1]).toMatchObject({ type: "container", subType: "toc", body: [] });
  expect(ast.body[0]?.body?.[0]).toMatchObject({ type: "heading", value: "Navigation" });
});


it.each([undefined, "navigation", "same"])("pins portable TOC targets when authored navigation contains a matching heading (%s)", id => {
  const heading = { type: "heading", attrs: { level: 2, ...(id ? { id } : {}) }, content: [{ type: "text", text: "Same" }] };
  const editor = { type: "doc", content: [
    { type: "loomaTableOfContents", content: [heading] },
    { type: "loomaTableOfContents" },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Same" }] },
  ] };
  const before = JSON.stringify(editor);
  for (const original of [undefined, editorDocumentToMarkdown(editor)]) {
    const saved = parse(editorDocumentToMarkdown(editor, { tableOfContents: "entries", original }));
    const documentHeading = saved.body[2]!;
    const target = saved.body[1]!.body![0]!.children![0]!.body![0]!.children![0]!.url;
    expect(documentHeading.id).toBeTruthy();
    expect(target).toBe(`#${documentHeading.id}`);
    expect(headingAnchors(saved).get(documentHeading)).toBe(documentHeading.id);
    expect(renderHtml(saved, { headingIds: true })).toContain(`id="${documentHeading.id}"`);
  }
  expect(JSON.stringify(editor)).toBe(before);
});
