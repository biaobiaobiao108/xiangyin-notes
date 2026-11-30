import { useEffect, useRef, useState } from "react";
import CodeBlock from "@tiptap/extension-code-block";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { Check, CircleAlert, Copy } from "lucide-react";
import { isMermaidLanguage, mermaidTokenSource } from "../mermaid/protocol";
import { copyPlainText } from "../ui/clipboard";
import { MermaidCodeBlock } from "./mermaid-code-block";

function CodeBlockCopyView(props: NodeViewProps) {
  const { node } = props;
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  const resetTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  const copy = async () => {
    let copied = false;
    try {
      await copyPlainText(node.textContent);
      copied = true;
    } catch {
      copied = false;
    }

    if (!mountedRef.current) return;
    setStatus(copied ? "copied" : "error");
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      setStatus("idle");
    }, 1600);
  };

  const Icon = status === "copied" ? Check : status === "error" ? CircleAlert : Copy;
  const label = status === "copied" ? "代码已复制" : status === "error" ? "复制失败" : "复制代码";
  const language = typeof node.attrs?.language === "string" ? node.attrs.language.trim() : "";
  const isMermaid = isMermaidLanguage(language);

  const copyButton = (
    <button
      className={`code-block-copy-button ${status === "idle" ? "" : `is-${status}`}`}
      type="button"
      contentEditable={false}
      data-drag-handle-anchor={isMermaid ? undefined : ""}
      data-drag-handle-ignore={isMermaid ? "" : undefined}
      aria-label={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void copy()}
    >
      <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
      <span className="visually-hidden" aria-live="polite">
        {label}
      </span>
    </button>
  );
  if (isMermaid) return <MermaidCodeBlock {...props} copyButton={copyButton} />;

  return (
    <NodeViewWrapper as="pre" className="code-block-node-view" style={{ whiteSpace: "pre-wrap" }}>
      {language ? (
        <span
          className="code-block-language"
          contentEditable={false}
          aria-hidden="true"
          data-drag-handle-ignore=""
        >
          {language}
        </span>
      ) : null}
      {copyButton}
      <NodeViewContent<"code"> as="code" />
    </NodeViewWrapper>
  );
}

export const CodeBlockWithCopy = CodeBlock.extend({
  parseMarkdown(token, helpers) {
    if (isMermaidLanguage(token.lang) && token.raw) {
      return this.parent!(
        {
          ...token,
          raw: token.raw.replace(/^ {1,3}(?=`{3}|~{3})/u, ""),
          text: mermaidTokenSource(token.text ?? "", token.raw),
        },
        helpers,
      );
    }
    return this.parent!(token, helpers);
  },
  renderMarkdown(node, helpers, context) {
    const language = node.attrs?.language;
    if (!isMermaidLanguage(language)) return this.parent!(node, helpers, context);

    const source = node.content ? helpers.renderChildren(node.content) : "";
    let backticks = 3;
    let tildes = 3;
    // An enclosing fence must be longer than any closing fence in the diagram text.
    for (const match of source.matchAll(/^ {0,3}(`{3,}|~{3,})[`~]*[\t ]*$/gmu)) {
      const marker = match[1]!;
      if (marker.startsWith("`")) backticks = Math.max(backticks, marker.length + 1);
      else tildes = Math.max(tildes, marker.length + 1);
    }
    const fence =
      backticks <= tildes && !language.includes("`") ? "`".repeat(backticks) : "~".repeat(tildes);
    return `${fence}${language}\n${source}\n${fence}`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockCopyView);
  },
});
