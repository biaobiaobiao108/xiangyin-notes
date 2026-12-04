import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickMemoHeader } from "../app/memos/quick-memo-dialog";

test("quick memo header exposes a labelled title and accessible close control", () => {
  const html = renderToStaticMarkup(
    createElement(QuickMemoHeader, { titleId: "quick-memo-title", onClose: () => {} }),
  );

  expect(html).toContain('<h2 id="quick-memo-title">新建随记</h2>');
  expect(html).toContain('class="icon-button quick-memo-close"');
  expect(html).toContain('aria-label="关闭新建随记"');
});
