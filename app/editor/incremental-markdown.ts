import type { Editor, JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

type CachedBlock = {
  previousEmptyParagraph: boolean;
  markdown: string;
};

export type MarkdownBlockCache = WeakMap<ProseMirrorNode, CachedBlock>;

/**
 * Serializes top-level blocks independently, reusing unchanged ProseMirror
 * nodes. Tiptap's document renderer joins blocks with blank lines; only a
 * paragraph checks the previous block, and only to detect an empty paragraph.
 */
export function serializeEditorMarkdown(editor: Editor, cache: MarkdownBlockCache): string {
  const manager: unknown = Reflect.get(editor, "markdown");
  if (!(manager instanceof MarkdownManager))
    throw new Error("Markdown extension is required for serialization");

  const blocks: string[] = [];
  const doc = editor.state.doc;
  doc.forEach((node, _offset, index) => {
    const previous = index > 0 ? doc.child(index - 1) : null;
    const previousEmptyParagraph =
      previous?.type.name === "paragraph" && previous.content.size === 0;
    const cached = cache.get(node);
    if (cached?.previousEmptyParagraph === previousEmptyParagraph) {
      blocks.push(cached.markdown);
      return;
    }

    const content: JSONContent = node.toJSON();
    const parent: JSONContent = { type: "doc" };
    let contentIndex = 0;
    if (previousEmptyParagraph && node.type.name === "paragraph" && node.content.size === 0) {
      parent.content = [{ type: "paragraph", content: [] }, content];
      contentIndex = 1;
    }
    const markdown = manager.renderNodeToMarkdown(content, parent, contentIndex);
    cache.set(node, { previousEmptyParagraph, markdown });
    blocks.push(markdown);
  });

  const markdown = blocks.join("\n\n");
  const visible = markdown.replaceAll("&nbsp;", "").replaceAll("\u00a0", "").trim();
  return visible ? markdown : "";
}
