import { COPY_BUTTON, updateCodeCopy } from "../ui/code-copy";
import { useEffect, useRef, useState } from "react";
import CodeBlock from "@tiptap/extension-code-block";
import { ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Check, CircleAlert, Copy } from "lucide-react";
import { isMermaidLanguage } from "../mermaid/protocol";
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

  const copyButton = (
    <button
      className={`code-block-copy-button ${status === "idle" ? "" : `is-${status}`}`}
      type="button"
      contentEditable={false}
      data-drag-handle-ignore=""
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
  return <MermaidCodeBlock {...props} copyButton={copyButton} />;
}
export const CodeBlockWithCopy = CodeBlock.extend({
  parseMarkdown(token, helpers) {
    if (isMermaidLanguage(token.lang) && token.raw) {
      return this.parent!(
        {
          ...token,
          raw: token.raw.replace(/^ {1,3}(?=`{3}|~{3})/u, ""),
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
    const diagram = ReactNodeViewRenderer(CodeBlockCopyView, {
      update: ({ newNode, updateProps }) => {
        if (newNode.type.name !== "codeBlock" || !isMermaidLanguage(newNode.attrs.language))
          return false;
        updateProps();
        return true;
      },
    });
    return (props) => {
      let current = props.node;
      if (isMermaidLanguage(current.attrs.language)) return diagram(props);
      // Keep the editable DOM in place. Moving it into a React portal forces a selection/layout read per block.
      const dom = document.createElement("div");
      dom.className = "node-codeBlock";
      const pre = document.createElement("pre");
      pre.className = "code-block-node-view";
      pre.style.whiteSpace = "pre-wrap";
      pre.dataset.nodeViewWrapper = "";
      dom.append(pre);
      const language =
        typeof current.attrs.language === "string" ? current.attrs.language.trim() : "";
      if (language) {
        const badge = document.createElement("span");
        badge.className = "code-block-language";
        badge.contentEditable = "false";
        badge.setAttribute("aria-hidden", "true");
        badge.dataset.dragHandleIgnore = "";
        badge.textContent = language;
        pre.append(badge);
      }
      pre.insertAdjacentHTML("beforeend", COPY_BUTTON);
      const button = pre.querySelector("button")!;
      button.contentEditable = "false";
      button.dataset.dragHandleAnchor = "";
      button.onmousedown = (event) => event.preventDefault();
      const code = document.createElement("code");
      code.dataset.nodeViewContent = "";
      pre.append(code);
      let timer: number | undefined;
      let destroyed = false;
      button.onclick = async () => {
        let status: "copied" | "error";
        try {
          await copyPlainText(current.textContent);
          status = "copied";
        } catch {
          status = "error";
        }
        if (destroyed) return;
        updateCodeCopy(button, status);
        window.clearTimeout(timer);
        timer = window.setTimeout(() => updateCodeCopy(button, "idle"), 1600);
      };
      return {
        dom,
        contentDOM: code,
        update(node) {
          if (!node.sameMarkup(current)) return false;
          current = node;
          return true;
        },
        stopEvent(event) {
          return event.target instanceof Node && button.contains(event.target);
        },
        ignoreMutation(mutation) {
          return mutation.type !== "selection" && button.contains(mutation.target);
        },
        destroy() {
          destroyed = true;
          window.clearTimeout(timer);
        },
      };
    };
  },
});
