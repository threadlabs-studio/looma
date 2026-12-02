/**
 * Looma list behavior extension:
 * - Enter in list/task items keeps the user in the list
 * - Backspace at start of an empty list/task item exits the list
 * - Backspace in the empty paragraph after a list returns to the last item
 */

import { Extension, type Editor } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";

function isEmptyParagraphAtStart(editor: Editor): boolean {
  const { selection } = editor.state;
  return (
    selection.empty &&
    selection.$from.parent.isTextblock &&
    selection.$from.parent.content.size === 0 &&
    selection.$from.parentOffset === 0
  );
}

export const LoomaListBehavior = Extension.create({
  name: "loomaListBehavior",

  addKeyboardShortcuts() {
    return {
      Enter: () => {
        if (this.editor.isActive("taskItem")) {
          return this.editor.commands.splitListItem("taskItem");
        }
        if (this.editor.isActive("listItem")) {
          return this.editor.commands.splitListItem("listItem");
        }
        return false;
      },

      Backspace: () => {
        if (!isEmptyParagraphAtStart(this.editor)) {
          return false;
        }
        if (this.editor.isActive("taskItem")) {
          return this.editor.commands.liftListItem("taskItem");
        }
        if (this.editor.isActive("listItem")) {
          return this.editor.commands.liftListItem("listItem");
        }
        return this.editor.commands.command(({ tr, dispatch }) => {
          const { $from } = tr.selection;
          if ($from.parent.type.name !== "paragraph") return false;
          const boundary = tr.doc.resolve($from.before());
          const previous = boundary.nodeBefore;
          if (!previous || !["bulletList", "orderedList", "taskList"].includes(previous.type.name)) return false;
          const endOfItem = Selection.findFrom(boundary, -1, true);
          if (!endOfItem || endOfItem.from <= boundary.pos - previous.nodeSize) return false;
          if (dispatch) {
            tr.delete(boundary.pos, $from.after());
            tr.setSelection(Selection.near(tr.doc.resolve(endOfItem.from), -1)).scrollIntoView();
          }
          return true;
        });
      },
    };
  },
});
