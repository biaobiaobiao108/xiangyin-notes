import { Markdown } from "@tiptap/markdown";
import { type marked } from "marked";
import { createXiangyingMarked } from "../../shared/markdown-lexer";

// Marked already breaks at [, < and blockquote markers. Without an explicit
// start callback Tiptap would construct a second lexer for each text run.
export function nativeMarkdownBoundary() {
  return -1;
}

// Only the browser benchmark opts into User Timing, before loading the editor.
export const measureEditor = performance.getEntriesByName("xiangyin:benchmark", "mark").length > 0;
const XiangyingMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    if (measureEditor) performance.mark("markdown:start");
    this.parent?.(event);
    if (measureEditor) performance.mark("markdown:end");
  },
  addOptions() {
    return {
      ...this.parent!(),
      // Tiptap registers tokenizers on this instance when it creates a manager.
      marked: createXiangyingMarked() as unknown as typeof marked,
    };
  },
});

export function createMarkdownExtension() {
  return XiangyingMarkdown;
}
