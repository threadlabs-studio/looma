import type { Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

function textHeader(row: Node): boolean {
  return row.children.every(cell => cell.textContent.trim()
    && cell.children.every(block => block.isTextblock
      && block.children.every(inline => inline.isText && !inline.marks.some(mark => mark.type.name === "link"))));
}

function readingTableDecorations(doc: Node): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((table, tablePos) => {
    if (table.type.spec.tableRole !== "table") return;
    const end = tablePos + table.nodeSize;
    const wrapper = Decoration.node(tablePos, end, { nodeName: "div", "data-looma-reading-table": "" });
    const grid = TableMap.get(table);
    // A vertical merge belongs to multiple records. Keep a scrollable grid
    // so the reader can still see exactly which rows the merged value covers.
    if (grid.width < 2 || table.children.some(row => row.children.some(cell => cell.attrs.rowspan > 1))) {
      decorations.push(wrapper);
      return;
    }

    let headerRows = 0;
    while (headerRows < table.childCount
      && table.child(headerRows).children.every(cell => cell.type.spec.tableRole === "header_cell")) headerRows += 1;
    if (headerRows === table.childCount) {
      decorations.push(wrapper);
      return;
    }
    const columnLabels = Array.from({ length: grid.width }, (_, column) =>
      Array.from({ length: headerRows }, (_, row) => table.nodeAt(grid.map[row * grid.width + column]!)?.textContent.trim() ?? "")
        .filter(Boolean).join(" / "));

    decorations.push(Decoration.node(tablePos, end, { role: "table", "data-looma-stacked-table": "" }), wrapper);
    table.forEach((row, rowOffset, index) => {
      const rowPos = tablePos + 1 + rowOffset;
      const columnHeaders = index < headerRows;
      decorations.push(Decoration.node(rowPos, rowPos + row.nodeSize, {
        role: "row",
        // Leave linked and otherwise interactive headers visible.
        ...(columnHeaders && textHeader(row) ? { "data-looma-stacked-headers": "" } : {}),
      }));
      row.forEach((cell, cellOffset) => {
        const cellPos = rowPos + 1 + cellOffset;
        const gridStart = index * grid.width;
        const column = grid.map.indexOf(cellPos - tablePos - 1, gridStart) - gridStart;
        const label = column < 0 ? "" : [...new Set(columnLabels.slice(column, column + Number(cell.attrs.colspan)))]
          .filter(Boolean).join(" / ");
        const heading = cell.type.spec.tableRole === "header_cell";
        decorations.push(Decoration.node(cellPos, cellPos + cell.nodeSize, {
          role: heading ? columnHeaders ? "columnheader" : "rowheader" : "cell",
          ...(heading ? { scope: columnHeaders ? "col" : "row" } : {}),
          ...(!columnHeaders && label ? { "data-looma-column-label": label } : {}),
        }));
      });
    });
  });
  return DecorationSet.create(doc, decorations);
}

/** Reflow table cells for reading without changing the stored document or editor geometry. */
export function readingTables(isEditable: () => boolean) {
  const cache = new WeakMap<Node, DecorationSet>();
  return new Plugin({
    props: {
      decorations({ doc }) {
        if (isEditable()) return null;
        const previous = cache.get(doc);
        if (previous) return previous;
        const decorations = readingTableDecorations(doc);
        cache.set(doc, decorations);
        return decorations;
      },
    },
  });
}
