import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  isSafeHref,
  MarkdownContent,
  splitTextWithMentions,
} from "../MarkdownContent.js";

describe("MarkdownContent", () => {
  it("renders headings, emphasis, lists, task lists, tables, and blockquotes", () => {
    const md = [
      "# 架构方案",
      "",
      "支持 **加粗**、*斜体*、~~删除线~~ 与 `inline_code`。",
      "",
      "- [x] 启用 RLS",
      "- [ ] 补充回归用例",
      "",
      "> 注意：所有查询必须携带租户上下文",
      "",
      "| 字段 | 类型 |",
      "| --- | --- |",
      "| tenant_id | uuid |",
    ].join("\n");

    const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: md }));

    expect(html).toContain("<h1");
    expect(html).toContain("架构方案");
    expect(html).toContain("<strong");
    expect(html).toContain("<em");
    expect(html).toContain("<del");
    expect(html).toContain("<code");
    expect(html).toContain("inline_code");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<blockquote");
    expect(html).toContain("<table");
    expect(html).toContain("tenant_id");
  });

  it("renders fenced code blocks with language label, syntax highlighting, and copy button", () => {
    const md = [
      "```ts",
      "const tenantId: string = 't-1';",
      "```",
      "",
      "```",
      "plain block without language",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: md }));

    expect(html).toContain("nexo-code-block");
    expect(html).toContain(">ts<");
    expect(html).toContain(">text<");
    expect(html).toContain('aria-label="复制代码"');
    expect(html).toContain("hljs-keyword");
    expect(html).toContain("plain block without language");
  });

  it("highlights @mentions in prose but ignores emails and code spans", () => {
    const segments = splitTextWithMentions("需求已拆解。@架构师 请联系 admin@example.com 并抄送 @研发工程师");
    expect(segments).toEqual([
      { type: "text", value: "需求已拆解。" },
      { type: "mention", value: "@架构师" },
      { type: "text", value: " 请联系 admin@example.com 并抄送 " },
      { type: "mention", value: "@研发工程师" },
    ]);

    const md = "请 @架构师 查看 `@nexo/shared` 和 [docs@nexo](https://example.com)";
    const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: md }));

    expect(html).toContain(">@架构师</span>");
    expect(html).toContain(">@nexo/shared</code>");
    expect(html).not.toContain(">@nexo</span>");
    expect(html).not.toContain("node=");
  });

  it("sanitizes unsafe links and opens external links safely in new tab", () => {
    expect(isSafeHref("https://example.com")).toBe(true);
    expect(isSafeHref("http://localhost:3000")).toBe(true);
    expect(isSafeHref("mailto:test@example.com")).toBe(true);
    expect(isSafeHref("javascript:alert(1)")).toBe(false);

    const md = "[安全链接](https://example.com) 与 [危险链接](javascript:alert(1))";
    const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: md }));

    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("javascript:");
  });

  it("handles incomplete streaming markdown gracefully without throwing", () => {
    const partial = "## 正在输出\n\n```sql\nSELECT * FROM customers WHERE tenant_id = $1";
    const html = renderToStaticMarkup(
      React.createElement(MarkdownContent, { content: partial, streaming: true })
    );

    expect(html).toContain('data-streaming="true"');
    expect(html).toContain("<h2");
    expect(html).toContain("SELECT");
  });
});
