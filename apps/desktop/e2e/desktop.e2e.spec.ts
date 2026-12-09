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

    // All 4 agents present in bottom status roster with 候命 status
    for (const roleName of ["产品经理", "架构师", "研发工程师", "测试工程师"]) {
      await expect(page.getByText(roleName).first()).toBeVisible();
    }
    await expect(page.getByText("候命", { exact: true })).toHaveCount(4);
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
    expect(pageErrors).toEqual([]);
  });

  test("opens agent inspector drawer with provider binding, subagent switch, and shared memory", async () => {
    // Click 研发工程师 row in bottom status bar
    await page.locator("div.group", { hasText: "研发工程师" }).first().click();

    await expect(page.getByText("研发工程师 · Worktree")).toBeVisible();
    await expect(page.getByText("允许引擎原生 Subagent")).toBeVisible();
    await expect(page.locator("select")).toBeVisible();

    // Switch to Shared Memory tab and verify Architect's ADR was persisted across engines
    await page.getByRole("tab", { name: /记忆/ }).click();
    await expect(page.getByText(/多租户隔离架构/)).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("configures native notifications, adds remote ntfy webhook, and views CC Switch tab", async () => {
    await page.getByRole("button", { name: /偏好设置 \/ Webhook 通知/ }).click();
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
    expect(pageErrors).toEqual([]);
  });
});
