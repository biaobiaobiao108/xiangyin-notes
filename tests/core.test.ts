import { describe, expect, test } from "bun:test";
import {
  authPasswordWarning,
  buildFtsQuery,
  constantTimeEqual,
  createOpaqueToken,
  derivePassword,
  formatPreview,
  hashPassword,
  noteAssetIds,
  noteImageSources,
  PASSWORD_ITERATIONS,
  rateLimitClientAddress,
  readBodyBytes,
  readJson,
  TOKEN_MIN_LENGTH,
  validNoteLinkDestination,
} from "../server/core";
import { requireApiToken } from "../server/api-token";
import { getAuthCredentials } from "../server/routes/auth";
import {
  buildFtsMatchQuery,
  searchContains,
  searchSnippet,
  searchTermNeedsCaseFolding,
} from "../server/search-text";

describe("security helpers", () => {
  test("rejects tokens below the minimum length but accepts any non-empty password", () => {
    expect(TOKEN_MIN_LENGTH).toBe(32);
    expect(
      getAuthCredentials({
        XIANGYING_USERNAME: "owner",
        XIANGYING_PASSWORD: "",
      }),
    ).toBeNull();
    expect(
      getAuthCredentials({
        XIANGYING_USERNAME: "owner",
      }),
    ).toBeNull();
    expect(
      getAuthCredentials({
        XIANGYING_USERNAME: "owner",
        XIANGYING_PASSWORD: "x",
      }),
    ).toEqual({ username: "owner", password: "x" });
    // Short passwords remain accepted but are flagged for a startup warning.
    expect(authPasswordWarning({ username: "owner", password: "x" })).toContain("弱口令提醒");
    expect(authPasswordWarning({ username: "owner", password: "123456789012" })).toBeNull();
    expect(authPasswordWarning(null)).toBeNull();

    const shortToken = "t".repeat(TOKEN_MIN_LENGTH - 1);
    const shortResult = requireApiToken(
      new Request("http://localhost/api/import", {
        headers: { Authorization: `Bearer ${shortToken}` },
      }),
      { XIANGYING_API_TOKEN: shortToken },
    );
    expect(shortResult?.status).toBe(503);

    const longToken = "t".repeat(TOKEN_MIN_LENGTH);
    expect(
      requireApiToken(
        new Request("http://localhost/api/import", {
          headers: { Authorization: `Bearer ${longToken}` },
        }),
        { XIANGYING_API_TOKEN: longToken },
      ),
    ).toBeNull();
    expect(
      requireApiToken(
        new Request("http://localhost/api/import", {
          headers: { Authorization: "Bearer wrong-token-that-is-long-enough-1234" },
        }),
        { XIANGYING_API_TOKEN: longToken },
      )?.status,
    ).toBe(401);
  });

  test("creates URL-safe opaque tokens", () => {
    const token = createOpaqueToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token.length).toBeGreaterThan(40);
  });

  test("hashes and verifies passwords with a unique salt", async () => {
    const first = await hashPassword("a long passphrase for testing");
    const second = await hashPassword("a long passphrase for testing");
    expect(first.salt).not.toBe(second.salt);
    expect(first.iterations).toBe(PASSWORD_ITERATIONS);
    expect(await derivePassword("a long passphrase for testing", first.salt)).toBe(first.hash);
    expect(await derivePassword("wrong passphrase", first.salt)).not.toBe(first.hash);
    expect(constantTimeEqual(first.hash, first.hash)).toBe(true);
    expect(constantTimeEqual(first.hash, second.hash)).toBe(false);
    expect(constantTimeEqual("short", "longer_string")).toBe(false);
    expect(constantTimeEqual("", "non_empty")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("same_secret_token", "same_secret_token")).toBe(true);
  });

  test("only trusts forwarded client IPs from explicitly trusted proxy peers", () => {
    const spoofedRequest = new Request("http://example.test", {
      headers: { "X-Forwarded-For": "198.51.100.9" },
    });
    expect(rateLimitClientAddress(spoofedRequest, { TRUST_PROXY: "true" }, "203.0.113.8")).toBe(
      "203.0.113.8",
    );

    const forwardedRequest = new Request("http://example.test", {
      headers: { "X-Forwarded-For": "198.51.100.9, 127.0.0.1" },
    });
    expect(
      rateLimitClientAddress(
        forwardedRequest,
        {
          TRUST_PROXY: "true",
          TRUSTED_PROXY_ADDRESSES: "127.0.0.1, ::1",
        },
        "::ffff:127.0.0.1",
      ),
    ).toBe("198.51.100.9");
    const invalidForwardedRequest = new Request("http://example.test", {
      headers: { "X-Forwarded-For": "not-an-ip" },
    });
    expect(
      rateLimitClientAddress(
        invalidForwardedRequest,
        {
          TRUST_PROXY: "true",
          TRUSTED_PROXY_ADDRESSES: "127.0.0.1",
        },
        "127.0.0.1",
      ),
    ).toBe("127.0.0.1");

    const spoofedLeftmostRequest = new Request("http://example.test", {
      headers: { "X-Forwarded-For": "203.0.113.55, 198.51.100.9, 10.0.0.2" },
    });
    expect(
      rateLimitClientAddress(
        spoofedLeftmostRequest,
        {
          TRUST_PROXY: "true",
          TRUSTED_PROXY_ADDRESSES: "127.0.0.1, 10.0.0.2",
        },
        "127.0.0.1",
      ),
    ).toBe("198.51.100.9");

    const realIpPreferredRequest = new Request("http://example.test", {
      headers: {
        "X-Forwarded-For": "203.0.113.55",
        "X-Real-IP": "198.51.100.12",
      },
    });
    expect(
      rateLimitClientAddress(
        realIpPreferredRequest,
        {
          TRUST_PROXY: "true",
          TRUSTED_PROXY_ADDRESSES: "127.0.0.1",
        },
        "127.0.0.1",
      ),
    ).toBe("198.51.100.12");
  });

  test("sets secure cookie flag based on protocol and environment", async () => {
    const { setSessionCookie } = await import("../server/routes/auth");
    const httpsReq = new Request("https://notes.example.com/api/auth/login");
    const httpReq = new Request("http://localhost:3000/api/auth/login");

    const headers1 = new Headers();
    setSessionCookie(headers1, httpsReq, "token123", {});
    expect(headers1.get("Set-Cookie")).toContain("; Secure");

    const headers2 = new Headers();
    setSessionCookie(headers2, httpReq, "token123", {});
    expect(headers2.get("Set-Cookie")).not.toContain("; Secure");

    const headers3 = new Headers();
    setSessionCookie(headers3, httpReq, "token123", { COOKIE_SECURE: "true" });
    expect(headers3.get("Set-Cookie")).toContain("; Secure");

    const headers4 = new Headers();
    setSessionCookie(headers4, httpsReq, "token123", { COOKIE_SECURE: "false" });
    expect(headers4.get("Set-Cookie")).not.toContain("; Secure");
  });
});

describe("bounded request body reads", () => {
  test.each([undefined, 2, 5, 8])(
    "preserves streamed bytes with Content-Length %s",
    async (contentLength) => {
      const request = new Request("http://example.test", {
        method: "POST",
        headers:
          contentLength === undefined ? undefined : { "Content-Length": String(contentLength) },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Uint8Array.of(1, 2));
            controller.enqueue(Uint8Array.of(3, 4, 5));
            controller.close();
          },
        }),
      });

      const result = await readBodyBytes(request, 8);
      expect(result).toEqual({ ok: true, bytes: Uint8Array.of(1, 2, 3, 4, 5) });
      if (result.ok) expect(result.bytes.buffer.byteLength).toBe(5);
    },
  );
});

describe("Markdown asset references", () => {
  test("allows safe link schemes and rejects executable destinations", () => {
    for (const destination of [
      "https://example.com/a",
      "http://example.com",
      "mailto:a@example.com",
      "tel:+8613800000000",
      "#section",
      "/api/notes",
      "../note",
      "//example.com/path",
    ])
      expect(validNoteLinkDestination(destination)).toBe(true);
    for (const destination of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "\u0001javascript:alert(1)",
      " javascript:alert(1)",
    ])
      expect(validNoteLinkDestination(destination)).toBe(false);
  });

  test("extracts destinations from actual Markdown links and images, not code or plain text", () => {
    const linkId = "123e4567-e89b-42d3-a456-426614174000";
    const imageId = "223e4567-e89b-42d3-a456-426614174000";
    const codeId = "323e4567-e89b-42d3-a456-426614174000";
    const markdown = [
      `A plain /api/assets/${codeId} string.`,
      `[file](/api/assets/${linkId})`,
      `[remote](https://example.com/api/assets/${codeId})`,
      `![image](/api/assets/${imageId})`,
      "```md",
      `![example](/api/assets/${codeId})`,
      "```",
    ].join("\n\n");

    expect(noteAssetIds(markdown)).toEqual([linkId, imageId]);
    expect(noteImageSources(markdown)).toEqual([`/api/assets/${imageId}`]);
  });

  test("preserves escaped image alt text and balanced parentheses in destinations", () => {
    const markdown = String.raw`![escaped \] alt](https://example.com/image(1).png)`;

    expect(noteImageSources(markdown)).toEqual(["https://example.com/image(1).png"]);
  });

  test("does not treat link-like image alt text as an asset reference", () => {
    const assetId = "423e4567-e89b-42d3-a456-426614174000";
    const markdown = String.raw`![alt [fake](/api/assets/${assetId})](https://example.com/a.png)`;

    expect(noteAssetIds(markdown)).toEqual([]);
    expect(noteImageSources(markdown)).toEqual(["https://example.com/a.png"]);
  });
});

describe("markdown and search helpers", () => {
  test("removes markdown syntax from note previews", () => {
    expect(formatPreview("# Heading\n\nA **quiet** note with `code`.")).toBe(
      "Heading\nA quiet note with code.",
    );
  });

  test("preserves identifier underscores and escaped hash characters in previews", () => {
    expect(
      formatPreview(
        [
          "行A `snake_case_identifier`",
          "行B __双下划线粗体__",
          "行C _单下划线斜体_",
          "行D **星号粗体**",
          "行E a_b_c",
          "行F \\#转义井号标签词",
          "行H get_note_id",
          "行I 中文之间_的下划线",
        ].join("\n\n"),
      ),
    ).toBe(
      [
        "行A snake_case_identifier",
        "行B 双下划线粗体",
        "行C 单下划线斜体",
        "行D 星号粗体",
        "行E a_b_c",
        "行F #转义井号标签词",
        "行H get_note_id",
        "行I 中文之间_的下划线",
      ].join("\n"),
    );
  });

  test("keeps underscore characters literal inside inline code spans", () => {
    expect(formatPreview("`_snake_case_` and __emphasis__")).toBe("_snake_case_ and emphasis");
  });

  test("preserves source line breaks inside plain text paragraphs", () => {
    expect(formatPreview("第一行普通正文\n第二行普通正文\n\n第三行段落")).toBe(
      "第一行普通正文\n第二行普通正文\n第三行段落",
    );
  });

  test("omits tag-only lines while retaining inline and escaped hash text", () => {
    expect(formatPreview("正文 #行内标签\n\n#标签一 #标签二\n\n\\#字面井号词")).toBe(
      "正文 #行内标签\n#字面井号词",
    );
  });

  test("treats trailing nonbreaking spaces and their HTML entities as whitespace", () => {
    expect(formatPreview("fdasfsad &nbsp; &nbsp; &nbsp;\n\n")).toBe("fdasfsad");
    expect(formatPreview("前&nbsp;文 &#160;中 &#xA0;后\u00a0结束")).toBe("前 文 中 后 结束");
  });

  test("preserves paragraph, heading, and list item boundaries in previews", () => {
    expect(
      formatPreview(
        "# Heading\n\nFirst paragraph\ncontinues.\n\nSecond paragraph.\n- first item\n- second item\n3. ordered item\n## Next heading\nFinal paragraph",
      ),
    ).toBe(
      "Heading\nFirst paragraph\ncontinues.\nSecond paragraph.\nfirst item\nsecond item\nordered item\nNext heading\nFinal paragraph",
    );
  });

  test("skips Markdown horizontal rules in note previews", () => {
    expect(formatPreview("Before rule.\n\n---\n\n* * *\n___\n\nAfter rule.")).toBe(
      "Before rule.\nAfter rule.",
    );
  });

  test("keeps preview work bounded for long markdown bodies", () => {
    expect(formatPreview(`${"x".repeat(1_000_000)} tail`)).toBe("x".repeat(180));
    expect(formatPreview(`before\n\n\`\`\`ts\n${"code ".repeat(100_000)}\n\`\`\`\nafter`)).toBe(
      "before\nafter",
    );
  });

  test("omits GFM tables, fenced code, indented code, supported callouts, and task list items", () => {
    const callouts = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]
      .map((type) => `> [!${type}]\n> hidden ${type}\n> second line`)
      .join("\n\n");
    const markdown = `Visible before.\n\n| Name | State |\n| :--- | ---: |\n| Table content | hidden |\n\nVisible after table.\n\n\`\`\`ts\nhidden fenced code\n\`\`\`\n\n~~~txt\nhidden tilde code\n~~~\n\n    hidden indented code\n\nVisible before callouts.\n\n${callouts}\n\nVisible before tasks.\n\n- [ ] 未完成任务\n- [x] 已完成任务\n* [X] 星号任务\n1. [ ] 编号任务\n[ ] 裸待办事项\n【】 中文待办事项\n\nVisible after tasks.`;

    const preview = formatPreview(markdown);
    expect(preview).toContain("Visible before.");
    expect(preview).toContain("Visible after table.");
    expect(preview).toContain("Visible before callouts.");
    expect(preview).toContain("Visible before tasks.");
    expect(preview).toContain("Visible after tasks.");
    expect(preview).not.toContain("Table content");
    expect(preview).not.toContain("hidden fenced code");
    expect(preview).not.toContain("hidden tilde code");
    expect(preview).not.toContain("hidden indented code");
    expect(preview).not.toContain("[ ]");
    expect(preview).not.toContain("[x]");
    expect(preview).not.toContain("未完成任务");
    expect(preview).not.toContain("已完成任务");
    expect(preview).not.toContain("星号任务");
    expect(preview).not.toContain("编号任务");
    expect(preview).not.toContain("裸待办事项");
    expect(preview).not.toContain("中文待办事项");
    for (const type of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
      expect(preview).not.toContain(`hidden ${type}`);
    }
  });

  test("excludes bare task checkboxes that follow paragraphs", () => {
    const markdown =
      "这是一段很长的段落内容。\n[ ] 放假宽带说老家\n[ ] 减肥快乐的送积分\n[ ] 发俊林独守空房俊林";
    expect(formatPreview(markdown)).toBe("这是一段很长的段落内容。");
  });

  test("keeps ordinary quotes and unknown callout markers in previews", () => {
    // 未识别的 callout 只是普通引用，标记按原文字面保留（方括号不再被吞掉）。
    expect(
      formatPreview("> A normal quote.\n> Still quoted.\n\n> [!CUSTOM]\n> Unknown content."),
    ).toBe("A normal quote.\nStill quoted.\n[!CUSTOM]\nUnknown content.");
  });

  test("keeps literal brackets and flattens wiki links in previews", () => {
    expect(formatPreview("数组 a[0] 与 a[1]")).toBe("数组 a[0] 与 a[1]");
    expect(
      formatPreview(
        "见 [[11111111-1111-4111-8111-111111111111|目标笔记]] 与 [[11111111-1111-4111-8111-111111111111|目标笔记|显示别名]]",
      ),
    ).toBe("见 目标笔记 与 显示别名");
    expect(formatPreview("【【目标笔记｜全角别名】】")).toBe("【【目标笔记｜全角别名】】");
  });

  test("skips supported callouts when the marker line also contains text", () => {
    for (const type of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
      expect(formatPreview(`Before.\n\n> [!${type}] 警示正文\n> 第二行\n\nAfter.`)).toBe(
        "Before.\nAfter.",
      );
    }
  });

  test("does not treat ordinary pipe text as a table", () => {
    expect(
      formatPreview(
        "A | B is just prose.\n\n| A | B |\n| --- | --- |\n| hidden | row |\n\nAfter the table.",
      ),
    ).toBe("A | B is just prose.\nAfter the table.");
  });

  test("does not expose image URLs in note previews", () => {
    expect(
      formatPreview(
        "![示例](/api/assets/11111111-1111-4111-8111-111111111111?w=640&h=360)\n\n正文说明",
      ),
    ).toBe("正文说明");
  });

  test("quotes search terms for FTS", () => {
    expect(buildFtsQuery("quiet thinking")).toBe('"quiet" AND "thinking"');
    expect(buildFtsMatchQuery(["xᲐy"])).toContain('"xაy"');
    expect(buildFtsMatchQuery(["xᲐy"])).toContain('"xᲐy"');
    expect(buildFtsMatchQuery(["ς"])).toContain('"σ"');
    expect(buildFtsMatchQuery(["ſ"])).toContain('"s"');
    expect(buildFtsMatchQuery(["xıy"])).toBe('"xıy"');
  });

  test("caches search patterns without changing matching semantics", () => {
    expect(searchContains("DOCKER 笔记", "docker")).toBe(true);
    expect(searchContains("Kſ", "ks")).toBe(true);
    expect(searchContains("a.b", ".")).toBe(true);
    expect(searchContains("axb", ".")).toBe(false);
    expect(searchContains("a+b", "a+b")).toBe(true);

    for (let index = 0; index < 80; index += 1)
      expect(searchContains(`term ${index}`, `term ${index}`)).toBe(true);
    expect(searchContains("term 0", "term 0")).toBe(true);
    expect(searchSnippet("prefix Docker suffix", JSON.stringify(["docker"]))).toContain("Docker");
  });

  test("only routes terms with a case mapping through the regex path", () => {
    expect(searchTermNeedsCaseFolding("项目")).toBe(false);
    expect(searchTermNeedsCaseFolding("a")).toBe(true);
    expect(searchTermNeedsCaseFolding("É")).toBe(true);
    expect(searchTermNeedsCaseFolding("\u0345")).toBe(true);
    expect(searchContains("\u0399", "\u0345")).toBe(true);
  });

  test("limits JSON request bodies by encoded byte length", async () => {
    const valid = await readJson<{ text: string }>(
      new Request("http://xiangying.test", {
        method: "POST",
        body: JSON.stringify({ text: "你好" }),
      }),
      32,
    );
    expect(valid).toEqual({ text: "你好" });

    const oversized = await readJson(
      new Request("http://xiangying.test", {
        method: "POST",
        body: JSON.stringify({ text: "你好" }),
        headers: { "Content-Length": "10" },
      }),
      10,
    );
    expect(oversized).toBeNull();
  });
});

describe("api token failure rate limit", () => {
  test("blocks repeated wrong tokens from one address but not correct tokens from another", async () => {
    const { openDatabase } = await import("../server/db");
    const { handleRequest } = await import("../server/index");
    const database = await openDatabase(":memory:");
    const env = {
      NODE_ENV: "production",
      XIANGYING_USERNAME: "owner",
      XIANGYING_PASSWORD: "a long passphrase 1234",
      XIANGYING_API_TOKEN: "t".repeat(32),
    };
    const wrong = (clientAddress: string) =>
      handleRequest(
        new Request("http://x.test/api/v1/notes", {
          headers: { Authorization: "Bearer wrong-token-that-is-long-enough-1234" },
        }),
        { database, environment: env, clientAddress },
      );
    try {
      let last = await wrong("203.0.113.9");
      for (let index = 0; index < 29; index++) last = await wrong("203.0.113.9");
      expect(last.status).toBe(401);
      const blocked = await wrong("203.0.113.9");
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get("Retry-After")).toBeTruthy();

      const otherAddress = await wrong("203.0.113.10");
      expect(otherAddress.status).toBe(401);
      const correct = await handleRequest(
        new Request("http://x.test/api/v1/notes", {
          headers: { Authorization: `Bearer ${"t".repeat(32)}` },
        }),
        { database, environment: env, clientAddress: "203.0.113.9" },
      );
      expect(correct.status).toBe(200);
    } finally {
      database.close();
    }
  });
});

describe("cookie mutation origin", () => {
  test("allows writes with no Origin and no Sec-Fetch-Site, allows same-origin fetch metadata", async () => {
    const { invalidCookieMutationOrigin } = await import("../server/index");
    const url = new URL("http://x.test/api/notes");
    const bare = new Request("http://x.test/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(invalidCookieMutationOrigin(bare, {}, url)).toBe(false);
    const sameOrigin = new Request("http://x.test/api/notes", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(invalidCookieMutationOrigin(sameOrigin, {}, url)).toBe(false);
    const withOrigin = new Request("http://x.test/api/notes", {
      method: "POST",
      headers: { Origin: "http://x.test", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(invalidCookieMutationOrigin(withOrigin, {}, url)).toBe(false);
    const get = new Request("http://x.test/api/notes");
    expect(invalidCookieMutationOrigin(get, {}, url)).toBe(false);
  });
});
