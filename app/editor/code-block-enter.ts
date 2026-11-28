import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { Plugin, TextSelection, type EditorState } from "@tiptap/pm/state";
import { isMermaidLanguage } from "../mermaid/protocol";

export function shouldExitCodeBlockOnEnter(state: EditorState) {
  const { selection } = state;
  const { $from } = selection;
  return (
    selection.empty &&
    $from.parent.type.name === "codeBlock" &&
    $from.parentOffset === $from.parent.content.size &&
    $from.parent.textContent.endsWith("\n")
  );
}

export function handleCodeBlockDoubleEnter(
  editor: Editor,
  event: { key?: string; isComposing?: boolean; keyCode?: number },
) {
  if (event.key !== "Enter") return false;
  if (editor.view.composing || event.isComposing || event.keyCode === 229) return false;
  if (!shouldExitCodeBlockOnEnter(editor.state)) return false;

  const { from } = editor.state.selection;
  return editor
    .chain()
    .command(({ tr }) => {
      tr.delete(from - 1, from);
      return true;
    })
    .exitCode()
    .run();
}

export function handleCodeBlockLeadingEscape(
  editor: Editor,
  event: { key?: string; isComposing?: boolean; keyCode?: number },
) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowLeft") return false;
  if (editor.view.composing || event.isComposing || event.keyCode === 229) return false;
  const { selection } = editor.state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.parent.type.name !== "codeBlock" || $from.before() !== 0) return false;
  if (event.key === "ArrowLeft" && $from.parentOffset !== 0) return false;
  if (
    event.key === "ArrowUp" &&
    $from.parent.textContent.slice(0, $from.parentOffset).includes("\n")
  )
    return false;
  const paragraph = editor.state.schema.nodes.paragraph;
  if (!paragraph) return false;

  return editor
    .chain()
    .command(({ tr }) => {
      tr.insert(0, paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, 1));
      return true;
    })
    .run();
}

export function handleEmptyParagraphBeforeCodeBlock(
  editor: Editor,
  event: { key?: string; isComposing?: boolean; keyCode?: number },
) {
  if (event.key !== "Backspace" && event.key !== "Delete") return false;
  if (editor.view.composing || event.isComposing || event.keyCode === 229) return false;
  const { selection, doc } = editor.state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if (
    $from.parent.type.name !== "paragraph" ||
    $from.parent.content.size !== 0 ||
    $from.before() !== 0 ||
    doc.childCount < 2
  )
    return false;
  const nextBlock = doc.child(1);
  if (nextBlock.type.name !== "codeBlock") return false;

  const isMermaid = isMermaidLanguage(
    typeof nextBlock.attrs.language === "string" ? nextBlock.attrs.language : null,
  );
  const tr = editor.state.tr.delete(0, $from.after());
  if (!isMermaid) {
    tr.setSelection(TextSelection.create(tr.doc, 1));
  }
  editor.view.dispatch(tr);
  if (isMermaid) {
    requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const block = editor.view.nodeDOM(0);
      if (block instanceof HTMLElement) {
        block
          .querySelector<HTMLButtonElement>(".mermaid-edit-trigger")
          ?.focus({ preventScroll: true });
      }
    });
  }
  return true;
}

export const CodeBlockDoubleEnter = Extension.create({
  name: "codeBlockDoubleEnter",
  priority: 110,

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleKeyDown: (_view, event) =>
            handleCodeBlockDoubleEnter(this.editor, event) ||
            handleCodeBlockLeadingEscape(this.editor, event) ||
            handleEmptyParagraphBeforeCodeBlock(this.editor, event),
        },
      }),
    ];
  },
});
