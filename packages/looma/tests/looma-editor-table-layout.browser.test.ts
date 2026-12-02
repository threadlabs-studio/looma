import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { getDefaultEditorExtensions, normalizeActiveTableColumnWidths } from "../src/editor/extensions";
import { markdownToEditorDocument } from "../src/editor/expressmark";
import "../src/components/ui-editor/ui-editor.css";
import "../src/components/ui-editor-surface/ui-editor-surface.css";
import "../tokens.css";
import "../theme-light.css";

const editors: Editor[] = [];

function table(columns: number, text: string, columnWidth?: number): JSONContent {
  return {
    type: "table",
    content: [{
      type: "tableRow",
      content: Array.from({ length: columns }, () => ({
        type: "tableCell",
        ...(columnWidth ? { attrs: { colspan: 1, rowspan: 1, colwidth: [columnWidth] } } : {}),
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      })),
    }],
  };
}

function mountTable(width: number, columns: number, text: string, columnWidth?: number) {
  const host = document.createElement("div");
  host.style.width = `${width}px`;
  document.body.append(host);
  const editor = new Editor({
    element: host,
    extensions: getDefaultEditorExtensions(),
    content: { type: "doc", content: [table(columns, text, columnWidth)] },
  });
  editors.push(editor);
  const wrapper = host.querySelector<HTMLElement>(".tableWrapper")!;
  const element = wrapper.querySelector<HTMLTableElement>("table")!;
  return { editor, wrapper, element };
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.innerHTML = "";
});

describe("LoomaEditor table layout (real browser)", () => {
  it("reads named Expressive Markdown table fields in a single column when the container narrows", () => {
    const host = document.createElement("div");
    host.className = "looma-editor";
    host.style.width = "720px";
    document.body.append(host);
    const content = markdownToEditorDocument([
      "::: table",
      "",
      "- Revision: `a762a63f20de98caf0f1b7a3941491976870c477`",
      "  Page: [Migration ledger](https://example.com/ledger)",
      "  State: Published",
      "",
      "- State: Reviewed",
      "  Page: Design notes",
      "",
      ":::",
    ].join("\n"));
    const editor = new Editor({ element: host, extensions: getDefaultEditorExtensions(), editable: false, content });
    editors.push(editor);
    const saved = editor.getJSON();
    const rows = host.querySelector("table")!.rows;
    expect(rows[1]!.cells[0]!.getBoundingClientRect().top).toBe(rows[1]!.cells[1]!.getBoundingClientRect().top);

    host.style.width = "345px";
    const cells = [...rows[1]!.cells];
    expect(cells.map(cell => cell.dataset.loomaColumnLabel)).toEqual(["Revision", "Page", "State"]);
    expect(cells[1]!.getBoundingClientRect().top).toBeGreaterThan(cells[0]!.getBoundingClientRect().top);
    expect(cells[1]!.getBoundingClientRect().left).toBe(cells[0]!.getBoundingClientRect().left);
    expect(cells[1]!.getBoundingClientRect().width).toBeGreaterThan(330);
    expect(getComputedStyle(cells[1]!, "::before").content).toContain("Page");
    expect(cells[1]!.querySelector("a")?.getAttribute("href")).toBe("https://example.com/ledger");
    expect(rows[2]!.cells[2]!.textContent).toBe("Reviewed");
    expect(editor.getJSON()).toEqual(saved);

    editor.setEditable(true);
    expect(getComputedStyle(host.querySelector("table")!).display).toBe("table");
    editor.setEditable(false);
    expect(getComputedStyle(host.querySelector("table")!).display).toBe("block");
  });

  it("keeps a grid scrollable when one cell belongs to several records", () => {
    const host = document.createElement("div");
    host.className = "looma-editor";
    host.style.width = "260px";
    document.body.append(host);
    const editor = new Editor({
      element: host,
      extensions: getDefaultEditorExtensions(),
      editable: false,
      content: "<table><tr><th>Release</th><th>Page</th><th>Revision</th></tr>"
        + "<tr><td rowspan=\"2\">December</td><td>Ledger</td><td>One</td></tr>"
        + "<tr><td>Guide</td><td>Two</td></tr></table>",
    });
    editors.push(editor);
    const table = host.querySelector("table")!;
    expect(getComputedStyle(table).display).toBe("table");
    expect(table.rows[1]!.cells[0]!.rowSpan).toBe(2);
    expect(table.parentElement!.scrollWidth).toBeGreaterThan(table.parentElement!.clientWidth);
  });

  it.each([375, 640])("keeps list items compact and preserves rich-list separation at %spx", (width) => {
    const host = document.createElement("div");
    host.className = "looma-editor";
    host.style.width = `${width}px`;
    document.body.append(host);
    const editor = new Editor({ element: host, extensions: getDefaultEditorExtensions(),
      content: '<table><tr><td><ul><li><p>First link</p></li><li><p>Second link</p></li></ul></td><td><ol><li><p>First paragraph</p><p>Second paragraph</p><ul><li><p>Nested item</p></li></ul></li></ol><p>After list</p></td></tr></table>' });
    editors.push(editor);
    const paragraphs = host.querySelectorAll("li > p");
    expect(getComputedStyle(paragraphs[0]!).marginBottom).toBe("0px");
    expect(getComputedStyle(paragraphs[1]!).marginBottom).toBe("0px");
    expect(getComputedStyle(host.querySelector("td > ul")!).marginBottom).toBe("0px");
    const decoration = document.createElement("div");
    decoration.className = "column-resize-handle";
    host.querySelector("td")!.append(decoration);
    expect(getComputedStyle(host.querySelector("td > ul")!).marginBottom).toBe("0px");
    const richParagraphs = host.querySelectorAll("ol > li > p");
    expect(parseFloat(getComputedStyle(richParagraphs[0]!).marginBottom)).toBeGreaterThan(0);
    expect(getComputedStyle(richParagraphs[1]!).marginBottom).toBe("0px");
    expect(parseFloat(getComputedStyle(host.querySelector("ol > li > ul")!).marginTop)).toBeGreaterThan(0);
    expect(parseFloat(getComputedStyle(host.querySelector("td > ol")!).marginBottom)).toBeGreaterThan(0);
  });
  it("fits a two-column table to the page and wraps long cell text", () => {
    const { wrapper, element } = mountTable(640, 2,
      "This is a deliberately long explanation that should wrap inside its cell rather than make the whole table wider than the page.");
    expect(element.getBoundingClientRect().width).toBeLessThanOrEqual(wrapper.clientWidth + 1);
    expect(element.getBoundingClientRect().width).toBeGreaterThanOrEqual(wrapper.clientWidth - 1);
  });

  it("keeps a many-column table scrollable instead of squeezing its cells", () => {
    const { wrapper, element } = mountTable(375, 6, "A choice");
    expect(element.getBoundingClientRect().width).toBeGreaterThan(wrapper.clientWidth);
    expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);
  });

  it.each<[number, number, number]>([[375, 2, 1], [640, 3, 1], [641, 3, 2], [640.5, 3, 1]])(
    "keeps a fitting %spx table inside its wrapper after saving column widths (columns=%s, border=%s)",
    (width, columns, border) => {
      const { editor, wrapper, element } = mountTable(width, columns, "Sized column");
      for (const cell of Array.from(element.rows[0]!.cells)) cell.style.borderWidth = `${border}px`;
      editor.commands.setTextSelection(3);
      const before = element.getBoundingClientRect().width;
      expect(wrapper.scrollWidth).toBe(wrapper.clientWidth);
      for (let iteration = 0; iteration < 3; iteration += 1) {
        normalizeActiveTableColumnWidths(editor, element);
        expect(wrapper.scrollWidth).toBe(wrapper.clientWidth);
        expect(element.getBoundingClientRect().width).toBeLessThanOrEqual(before);
      }
    }
  );

  it("keeps the column-resize hint inside a fitting phone table with larger text", () => {
    const { wrapper, element } = mountTable(303, 2, "Sized column");
    wrapper.style.setProperty("--ui-font-size-xs", "16px");
    const handle = document.createElement("div");
    handle.className = "column-resize-handle";
    element.rows[0]!.cells[0]!.append(handle);
    expect(wrapper.scrollWidth).toBe(wrapper.clientWidth);
  });

  it("retains deliberately wide saved column widths as a scrollable table", () => {
    const { editor, wrapper, element } = mountTable(640, 2, "Sized column", 500);
    editor.commands.setTextSelection(3);
    const before = element.getBoundingClientRect().width;
    normalizeActiveTableColumnWidths(editor, element);
    expect(element.getBoundingClientRect().width).toBe(before);
    expect(element.getBoundingClientRect().width).toBeGreaterThan(wrapper.clientWidth);
    expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);
  });
});
