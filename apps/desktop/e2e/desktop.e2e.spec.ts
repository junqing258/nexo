import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(CURRENT_DIR, "..");
const DESKTOP_MAIN_ENTRY = path.join(DESKTOP_DIR, "out/main/index.js");

let electronApp: ElectronApplication;
let page: Page;
let tmpDataDir: string;
const pageErrors: string[] = [];

test.beforeAll(async () => {
  tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-e2e-data-"));

  electronApp = await electron.launch({
    args: [DESKTOP_MAIN_ENTRY],
    cwd: DESKTOP_DIR,
    env: {
      ...process.env,
      NEXO_DATA_DIR: tmpDataDir,
      NEXO_RUNTIME_MODE: "demo",
      NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(","),
      no_proxy: [process.env.no_proxy, "127.0.0.1", "localhost"].filter(Boolean).join(","),
    },
  });

  page = await electronApp.firstWindow();
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  if (electronApp) {
    await electronApp.close();
  }
  if (tmpDataDir) {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test.describe("Nexo Electron Desktop E2E", () => {
  test("launches cleanly with preload bridge, dark workbench, and 4 standby agents", async () => {
    const hasBridge = await page.evaluate(() => typeof window.nexo?.chat?.sendMessage === "function");
    expect(hasBridge).toBe(true);

    // Header matches prototype: AI 软件开发团队 + 1 位人类 · 4 位 Agent
    await expect(page.getByRole("heading", { name: "AI 软件开发团队" })).toBeVisible();
    await expect(page.getByText(/1 位人类 · 4 位 Agent/)).toBeVisible();

    // All 4 agents present in top-right floating status panel with 候命 status
    const floatingPanel = page.getByTestId("team-status-floating-panel");
    await expect(floatingPanel).toBeVisible();
    for (const roleName of ["产品经理", "架构师", "研发工程师", "测试工程师"]) {
      await expect(floatingPanel.getByText(roleName)).toBeVisible();
    }
    await expect(floatingPanel.getByText("候命", { exact: true })).toHaveCount(4);

    // No percentage text inside the floating status panel
    await expect(floatingPanel).not.toContainText(/\d+%/);

    // Hovering an agent row must not change row height, and all progress rings stay vertically aligned
    const architectRow = floatingPanel.locator('[data-testid^="team-status-agent-row-"]', { hasText: "架构师" });
    const beforeHoverBox = await architectRow.boundingBox();
    await architectRow.hover();
    const afterHoverBox = await architectRow.boundingBox();
    expect(beforeHoverBox).not.toBeNull();
    expect(afterHoverBox).not.toBeNull();
    expect(Math.round(afterHoverBox!.height)).toBe(Math.round(beforeHoverBox!.height));

    const ringCenters = await page.evaluate(() => {
      const headerRing = document.querySelector('[data-testid="team-status-context-ring"]')?.getBoundingClientRect();
      const rowRings = Array.from(document.querySelectorAll('[data-testid^="agent-context-usage-"] svg')).map((el) =>
        el.getBoundingClientRect()
      );
      if (!headerRing || rowRings.length === 0) return null;
      return {
        headerCenterX: Math.round(headerRing.left + headerRing.width / 2),
        rowCenterXs: rowRings.map((r) => Math.round(r.left + r.width / 2)),
      };
    });
    expect(ringCenters).not.toBeNull();
    for (const cx of ringCenters!.rowCenterXs) {
      expect(Math.abs(cx - ringCenters!.headerCenterX)).toBeLessThanOrEqual(1);
    }

    // Floating panel can collapse into a compact pill and expand back
    await page.getByRole("button", { name: "收起团队状态浮窗" }).click();
    await expect(page.getByRole("button", { name: "展开团队状态浮窗" })).toBeVisible();
    await expect(page.getByText("候命", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "展开团队状态浮窗" }).click();
    await expect(floatingPanel.getByText("候命", { exact: true })).toHaveCount(4);

    // Floating bottom composer has ChatGPT-style split backdrop: upper half transparent, lower half opaque
    const composerStyles = await page.evaluate(() => {
      const backdrop = document.querySelector('[data-testid="chat-composer-backdrop"]');
      const lowerMask = document.querySelector('[data-testid="chat-composer-lower-mask"]');
      const card = document.querySelector('[data-testid="chat-composer-card"]');
      if (!backdrop || !lowerMask || !card) return null;
      const bs = getComputedStyle(backdrop);
      const ms = getComputedStyle(lowerMask);
      const cs = getComputedStyle(card);
      const br = backdrop.getBoundingClientRect();
      const mr = lowerMask.getBoundingClientRect();
      return {
        backdropBg: bs.backgroundColor,
        backdropImg: bs.backgroundImage,
        backdropPointerEvents: bs.pointerEvents,
        maskBg: ms.backgroundColor,
        maskPointerEvents: ms.pointerEvents,
        maskStartsMidway: Math.round(mr.top - br.top) === Math.round(br.height / 2),
        maskCoversBottom: Math.abs(mr.bottom - br.bottom) <= 1,
        cardBg: cs.backgroundColor,
        cardPointerEvents: cs.pointerEvents,
      };
    });
    expect(composerStyles).not.toBeNull();
    expect(composerStyles!.backdropBg).toBe("rgba(0, 0, 0, 0)");
    expect(composerStyles!.backdropImg).toBe("none");
    expect(composerStyles!.backdropPointerEvents).toBe("none");
    expect(composerStyles!.maskBg).not.toBe("rgba(0, 0, 0, 0)");
    expect(composerStyles!.maskPointerEvents).toBe("none");
    expect(composerStyles!.maskStartsMidway).toBe(true);
    expect(composerStyles!.maskCoversBottom).toBe(true);
    expect(composerStyles!.cardBg).not.toBe("rgba(0, 0, 0, 0)");
    expect(composerStyles!.cardPointerEvents).toBe("auto");

    // Focused composer must not show blue focus ring, and send button must be circular without text
    await page.locator("textarea").focus();
    const focusedCardShadow = await page
      .getByTestId("chat-composer-card")
      .evaluate((el) => getComputedStyle(el).boxShadow);
    expect(focusedCardShadow).not.toContain("59, 130, 246");

    const sendButton = page.getByRole("button", { name: "发送" });
    await expect(sendButton).toHaveText("");
    const sendBox = await sendButton.boundingBox();
    expect(sendBox).not.toBeNull();
    expect(Math.round(sendBox!.width)).toBe(Math.round(sendBox!.height));

    expect(pageErrors).toEqual([]);
  });

  test("supports @mention autocomplete and runs full 4-agent group chat loop in live UI", async () => {
    const input = page.locator("textarea");
    await input.fill("@");
    await expect(page.getByText("直达指定 Agent", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /@研发工程师/ }).click();
    await expect(input).toHaveValue("@研发工程师 ");

    // Clear and trigger the sample multi-tenant CRM workflow
    await input.fill("");
    await page.getByRole("button", { name: /填入示例需求/ }).click();
    await page.getByRole("button", { name: "发送" }).click();

    // Verify all 4 roles stream and complete the full PM -> Architect -> Dev -> QA -> Fix -> Retest chain
    await expect(page.getByText(/需求已拆解/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/PostgreSQL RLS/)).toBeVisible({ timeout: 12_000 });
    await expect(page.getByText(/已完成数据库迁移和核心 API/)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/发现一处租户权限隔离问题/)).toBeVisible({ timeout: 18_000 });
    await expect(page.getByText(/复测全部通过/)).toBeVisible({ timeout: 25_000 });

    // All agents settle back to 候命
    await expect(page.getByText("候命", { exact: true })).toHaveCount(4, { timeout: 10_000 });

    // Floating composer horizontally encloses message avatars & cards so nothing leaks past left/right edges
    const timelineBox = await page.getByTestId("chat-timeline-content").boundingBox();
    const composerBox = await page.getByTestId("chat-composer-card").boundingBox();
    const headerRightDividerBox = await page.getByTestId("chat-header-right-divider").boundingBox();
    expect(timelineBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(headerRightDividerBox).not.toBeNull();
    expect(composerBox!.x).toBeLessThanOrEqual(timelineBox!.x);
    expect(composerBox!.x + composerBox!.width).toBeGreaterThanOrEqual(timelineBox!.x + timelineBox!.width);
    // Top-right vertical divider stays aligned with the right border of the conversation column
    expect(Math.abs(headerRightDividerBox!.x - (timelineBox!.x + timelineBox!.width - 1))).toBeLessThanOrEqual(1);

    expect(pageErrors).toEqual([]);
  });

  test("opens agent inspector drawer with provider binding, subagent switch, and shared memory", async () => {
    // Click 研发工程师 row in top-right floating status panel
    await page.getByTestId("team-status-floating-panel").getByText("研发工程师", { exact: true }).click();

    await expect(page.getByText("研发工程师 · Worktree")).toBeVisible();

    // Top divider across chat pane and inspector pane must align to the exact pixel at y=0
    const chatHeaderBox = await page.getByTestId("chat-panel-header").boundingBox();
    const inspectorHeaderBox = await page.getByTestId("inspector-panel-header").boundingBox();
    expect(chatHeaderBox).not.toBeNull();
    expect(inspectorHeaderBox).not.toBeNull();
    expect(Math.round(chatHeaderBox!.y)).toBe(0);
    expect(Math.round(inspectorHeaderBox!.y)).toBe(0);
    expect(Math.round(chatHeaderBox!.height)).toBe(Math.round(inspectorHeaderBox!.height));
    expect(Math.round(chatHeaderBox!.y + chatHeaderBox!.height)).toBe(
      Math.round(inspectorHeaderBox!.y + inspectorHeaderBox!.height)
    );

    await expect(page.getByText("允许引擎原生 Subagent")).toBeVisible();
    await expect(page.locator("select")).toBeVisible();

    // Switch to Shared Memory tab and verify Architect's ADR was persisted across engines
    await page.getByRole("tab", { name: /记忆/ }).click();
    await expect(page.getByText(/多租户隔离架构/)).toBeVisible();

    // Switch to Logs tab and verify execution runs can be expanded for diagnostics
    await page.getByRole("tab", { name: /日志/ }).click();
    await expect(page.getByText(/全部 \(/)).toBeVisible();
    await page.getByRole("button", { name: /产品经理/ }).first().click();
    expect(pageErrors).toEqual([]);
  });

  test("configures native notifications, adds remote ntfy webhook, and views CC Switch tab", async () => {
    await page.getByRole("button", { name: /偏好设置/ }).click();
    await expect(page.getByText("Nexo 本地偏好与通知设置")).toBeVisible();

    // Native notification channel is pre-seeded
    await expect(page.getByText("Electron 原生桌面通知")).toBeVisible();

    // Add a remote ntfy webhook channel
    await page.getByPlaceholder(/ntfy\.sh/).fill("https://ntfy.sh/nexo-e2e-demo");
    await page.getByRole("button", { name: "保存远程通道" }).click();
    await expect(page.getByText("https://ntfy.sh/nexo-e2e-demo")).toBeVisible();

    // Switch to Engine & API Keys tab and verify CC Switch read-only section renders
    await page.getByRole("tab", { name: /引擎与 API Keys/ }).click();
    await expect(page.getByText("CC Switch 模型供应商（只读同步）")).toBeVisible();

    // Switch to Skills tab and create a custom Nexo skill
    await page.getByRole("tab", { name: /Skills 技能库/ }).click();
    await expect(page.getByText(/已发现本地 Skills/)).toBeVisible();
    await page.getByPlaceholder(/SQL 安全审计/).fill("SQL 安全审计");
    await page.getByPlaceholder(/sql-audit/).fill("sql-audit");
    await page.getByPlaceholder(/简要描述适用场景/).fill("审查多租户 SQL 与 RLS");
    await page.getByPlaceholder(/编写 Markdown 技能步骤/).fill("1. 检查所有表是否开启 RLS。");
    await page.getByRole("button", { name: "保存 Skill" }).click();
    await expect(page.getByText("SQL 安全审计").first()).toBeVisible();

    await page.getByRole("button", { name: "关闭" }).click();
    expect(pageErrors).toEqual([]);
  });

  test("manages team agents: creates, edits, and deletes an agent via Agent Management UI", async () => {
    await page.getByRole("button", { name: /成员管理/ }).click();
    await expect(page.getByText(/Agent 成员管理/)).toBeVisible();

    // Create a new agent using preset
    await page.getByRole("button", { name: "新增 Agent" }).click();
    await expect(page.getByRole("heading", { name: "新增团队 Agent" })).toBeVisible();
    await page.getByRole("button", { name: "代码审查员", exact: true }).click();
    await page.getByRole("button", { name: "创建 Agent" }).click();

    await expect(page.getByText(/1 位人类 · 5 位 Agent/)).toBeVisible();
    await expect(page.getByText("代码审查员").first()).toBeVisible();

    // Edit the newly created agent
    const reviewerCard = page.locator("div", { hasText: "代码审查员" }).filter({ has: page.getByRole("button", { name: "编辑" }) }).last();
    await reviewerCard.getByRole("button", { name: "编辑" }).click();
    await expect(page.getByRole("heading", { name: /编辑 Agent · 代码审查员/ })).toBeVisible();
    await page.locator("#agent-form-name").fill("安全审查专家");
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect(page.getByText("安全审查专家").first()).toBeVisible();

    // Delete the agent with inline confirmation
    await page.getByRole("button", { name: "删除 安全审查专家" }).click();
    await page.getByRole("button", { name: "确认删除" }).click();
    await expect(page.getByText(/1 位人类 · 4 位 Agent/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/Agent 成员管理/)).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test("renders markdown preview in composer and markdown elements in chat timeline", async () => {
    const input = page.locator("textarea");
    const markdownPrompt = [
      "### 接口联调清单",
      "",
      "- **鉴权**：校验 `tenant_id`",
      "",
      "```sql",
      "SELECT id FROM customers;",
      "```",
    ].join("\n");

    await input.fill(markdownPrompt);

    // Toggle composer Markdown preview
    await page.getByRole("button", { name: "预览 Markdown" }).click();
    await expect(page.locator(".nexo-markdown h3", { hasText: "接口联调清单" })).toBeVisible();
    await expect(page.locator(".nexo-code-block").last()).toBeVisible();

    // Send directly from preview mode and verify rendered Markdown in message timeline
    await page.getByRole("button", { name: "发送" }).click();
    await expect(page.locator("textarea")).toBeVisible();
    await expect(page.locator(".nexo-markdown h3", { hasText: "接口联调清单" })).toBeVisible();
    await expect(page.locator(".nexo-markdown strong", { hasText: "鉴权" })).toBeVisible();
    await expect(page.locator(".nexo-markdown code", { hasText: "tenant_id" })).toBeVisible();
    await expect(page.getByRole("button", { name: "复制代码" }).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("supports file attachment input via paste/drop and renders attachments in chat", async () => {
    await expect(page.getByRole("button", { name: "添加文件" })).toBeVisible();

    // Simulate pasting a text file into the composer textarea
    await page.locator("textarea").evaluate((el) => {
      const dt = new DataTransfer();
      dt.items.add(new File(["# Architecture Notes\nMulti-tenant RLS"], "notes.md", { type: "text/markdown" }));
      const event = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
    });

    // Attachment preview chip appears and Send button becomes enabled even without text
    await expect(page.getByRole("button", { name: "移除附件 notes.md" })).toBeVisible();
    const sendBtn = page.getByRole("button", { name: "发送" });
    await expect(sendBtn).toBeEnabled();

    await sendBtn.click();
    await expect(page.getByRole("button", { name: /notes\.md/ }).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("opens a true focused detached team window, deduplicates opens, syncs messages, and docks back", async () => {
    // Open detached window from main window
    const [detachedPage] = await Promise.all([
      electronApp.waitForEvent("window"),
      page.getByRole("button", { name: "独立窗体", exact: true }).click(),
    ]);
    detachedPage.on("pageerror", (err) => pageErrors.push(err.message));
    await detachedPage.waitForLoadState("domcontentloaded");

    // Detached window renders focused single-team chrome without team sidebar
    await expect(detachedPage.locator('[data-window-mode="detached"]')).toBeVisible();
    await expect(detachedPage.getByTestId("team-sidebar")).toHaveCount(0);
    await expect(detachedPage.getByTestId("detached-window-title")).toHaveText("AI 软件开发团队");
    await expect(detachedPage.getByTestId("detached-window-metrics")).toBeVisible();
    await expect(detachedPage.getByRole("button", { name: "收回主窗体", exact: true })).toBeVisible();

    // Main window reflects detached status in sidebar, header button, and status banner
    await expect(page.getByTestId("detached-team-banner")).toBeVisible();
    await expect(page.getByRole("button", { name: "聚焦独立窗体", exact: true })).toBeVisible();
    await expect(page.getByTestId("team-sidebar").getByText("独立中")).toBeVisible();

    // Clicking focus button does NOT spawn a duplicate 3rd window
    await page.getByRole("button", { name: "聚焦独立窗体", exact: true }).click();
    await expect.poll(() => electronApp.windows().length).toBe(2);

    // Sending a message in detached window syncs in real time to main window
    const syncMarker = "独立窗体实时同步验证-2026";
    await detachedPage.locator("textarea").fill(syncMarker);
    await detachedPage.getByRole("button", { name: "发送" }).click();
    await expect(detachedPage.getByText(syncMarker)).toBeVisible();
    await expect(page.getByText(syncMarker)).toBeVisible({ timeout: 5_000 });

    // Docking back closes the detached window and clears detached banner in main window
    const closePromise = detachedPage.waitForEvent("close");
    await detachedPage.getByRole("button", { name: "收回主窗体", exact: true }).click();
    await closePromise;

    await expect.poll(() => electronApp.windows().length).toBe(1);
    await expect(page.getByTestId("detached-team-banner")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "独立窗体", exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
