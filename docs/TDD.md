# Nexo 系统技术设计文档（TDD）—— 桌面端本地优先架构

> **文档状态**：草案 v1.5  
> **更新日期**：2026-12-09  
> **对应 PRD**：[PRD.md](./PRD.md)（v1.7，本地优先桌面应用 · 1 位人类 × N 位 Agent）  
> **技术路线**：方案 C（Electron + React + shadcn/ui + `@openai/codex-sdk` + `@anthropic-ai/claude-agent-sdk` + 自研 Agent Manager）

---

## 1. 设计目标与桌面进程架构

### 1.1 核心工程目标
1. **零运维开箱即用**：用户安装 `.dmg` / `.exe` 后即可使用，无需安装 PostgreSQL、Redis 或 Docker；全部数据落盘在单文件 SQLite（`~/.nexo/nexo.db`）中。
2. **UI 与 Agent 引擎进程隔离**：采用 Electron **三进程架构**（Main 壳进程 + `utilityProcess` 独立 Agent 后台引擎进程 + Renderer UI 渲染进程），保证 UI 刷新或重绘绝不卡顿，且关闭主窗口缩到托盘时，后台 Agent 仍可继续完成任务并推送系统原生通知。
3. **异构引擎透明化**：将 Codex 与 Claude Code 抽象为统一的 `AgentRuntimeAdapter`，上层调度、群聊、记忆与风控完全不感知底层 SDK 差异。
4. **零推理成本候命 & 强防冲突**：候命态释放 SDK 执行句柄；每个 Agent 通过本地持久化队列严格串行执行；写权限 Agent 使用独立 Git Worktree 分支隔离。

### 1.2 桌面框架选型：为什么选择 Electron（而非 Tauri）
- `@openai/codex-sdk` 与 `@anthropic-ai/claude-agent-sdk` 均为 **Node.js / TypeScript 原生生态**。
- **Electron** 内置与主进程一致的 Node.js 运行时，可直接以 `utilityProcess` 运行完整的 Agent Manager、SQLite 原生驱动（`better-sqlite3`）与两大官方 SDK，省去 Tauri 打包独立 Node Sidecar、跨平台二进制签名与进程通信桥接的维护负担。
- 同时天然支持 macOS/Windows 原生多窗体（每个团队可拆分为独立窗口）、系统托盘（Tray）、系统钥匙串（`safeStorage`）与 OS 通知。

### 1.3 Monorepo 项目结构规划

采用 `pnpm` Workspace + TypeScript：

```text
nexo/
├── apps/
│   └── desktop/                   # Electron 桌面应用（electron-vite + React + Tailwind + shadcn/ui）
│       ├── src/
│       │   ├── main/              # Electron Main：窗口管理、托盘、OS 通知、safeStorage、文件夹选择
│       │   ├── preload/           # contextBridge 暴露类型安全的 window.nexo API
│       │   ├── engine/            # Electron utilityProcess：Agent Manager、队列、SQLite、内建 MCP
│       │   └── renderer/          # React + Vite 暗色工作台 UI
│       │       ├── components/ui/ # shadcn/ui 原语组件（Button/Card/Badge/Command/Resizable 等）
│       │       ├── features/      # 业务模块（chat / roster / inspector / approval / settings）
│       │       └── stores/        # Zustand 状态管理（对接 IPC 流式事件）
│       └── electron-builder.yml   # macOS (.dmg) / Windows (.exe) 打包与自动更新配置
├── packages/
│   ├── shared/                    # 共享类型定义（Agent/Task/Message/IPC 契约/错误码）
│   ├── runtime-core/              # AgentRuntimeAdapter 抽象接口与归一化事件模型
│   ├── runtime-codex/             # @openai/codex-sdk / App Server 适配器实现
│   ├── runtime-claude/            # @anthropic-ai/claude-agent-sdk 适配器实现
│   ├── mcp-nexo/                  # 内置协作 MCP Server（127.0.0.1 回环 HTTP/SSE）
│   ├── provider-ccswitch/         # CC Switch (~/.cc-switch/cc-switch.db) 严格只读供应商解析器
│   ├── storage-sqlite/            # Drizzle ORM + node:sqlite + FTS5 + 本地队列
│   └── workspace-git/             # Git Worktree 管理、分支同步、Diff 与 Patch 封装
└── docs/
    ├── PRD.md
    └── TDD.md
```

### 1.4 桌面三进程架构全景图

```mermaid
flowchart TB
    subgraph Renderer["Renderer 进程（React + Vite，支持多窗体）"]
        ChatUI["群聊时间线 + 流式渲染"]
        RosterUI["底部常驻 Agent 状态栏"]
        DrawerUI["日志 / 任务树 / Diff / 审批抽屉"]
    end

    subgraph Main["Electron Main 进程（系统集成层）"]
        WinMgr["多窗体与标签管理"]
        Tray["系统托盘与原生通知 / powerMonitor"]
        Webhook["远程通知分发器（ntfy / 通用 Webhook）"]
        Keychain["safeStorage（钥匙串加解密）"]
        OSDialog["原生文件夹选择 / 打开 IDE 与 Finder"]
        IPCRouter["Typed IPC 桥接器"]
    end

    subgraph Engine["Engine 进程（Electron utilityProcess 后台守护）"]
        Router["混合路由引擎（@Mention / Chief）"]
        Manager["Agent Manager（生命周期 / 状态机）"]
        Guard["Guardrail 拦截器（跳数 / 预算 / 超时）"]
        Queue["Per-Agent 本地持久化调度队列"]
        Ctx["ContextBuilder（增量消息 + 记忆组装）"]
        MCP["内建 MCP Server（127.0.0.1 随机空闲端口）"]
    end

    subgraph Adapters["统一 Runtime 适配层"]
        Codex["CodexAdapter（@openai/codex-sdk）"]
        Claude["ClaudeAdapter（@anthropic-ai/claude-agent-sdk）"]
    end

    subgraph LocalFS["本机持久化与隔离（~/.nexo/）"]
        DB["nexo.db（SQLite WAL + sqlite-vec + FTS5）"]
        GitWT["workspaces/（独立 Git Worktree）"]
    end

    Renderer <-->|preload contextBridge IPC| IPCRouter
    IPCRouter <-->|MessagePort 双向流| Engine
    Engine -->|审批/完成/熔断事件| Tray
    Engine -->|异步远程推送事件| Webhook
    Keychain -->|按需注入解密后的 API Key 与 Webhook Token| Engine
    Keychain -->|解密 Webhook 鉴权头| Webhook
    Router --> Guard
    Guard --> Queue
    Queue --> Manager
    Manager --> Ctx
    Ctx --> DB
    Manager --> Codex
    Manager --> Claude
    Codex <-->|MCP Tools| MCP
    Claude <-->|MCP Tools| MCP
    MCP --> Manager
    MCP --> DB
    Codex --> GitWT
    Claude --> GitWT
```

### 1.5 端到端协作时序（还原原型图核心闭环）

```mermaid
sequenceDiagram
    participant Human as 人类（桌面 UI）
    participant Engine as Engine 进程（Agent Manager）
    participant DB as SQLite（消息/任务/队列）
    participant PM as 产品经理（Claude）
    participant Dev as 研发工程师（Codex）
    participant QA as 测试工程师（Codex）

    Human->>Engine: IPC 发送「开发一个支持多租户的 AI 客户管理系统」
    Engine->>DB: 写入消息 seq=1；无 @mention -> 路由默认协调者（PM）入队
    Engine->>PM: 唤醒并恢复 Session（状态 -> running）
    PM-->>Human: MessagePort 流式输出拆解结果 + @架构师（略中间环节）
    PM->>Engine: 执行完毕（状态 -> idle 候命）

    Note over Dev,QA: 架构师完成后交接研发，研发完成迁移与 API 并 @测试工程师
    Dev->>Engine: MCP assign_task(to=QA, branch="nexo/dev/t-101")
    Engine->>DB: 写入任务单与队列事件
    Engine->>QA: 同步 Worktree 到 nexo/dev/t-101 并唤醒（状态 -> running）
    QA->>QA: 执行自动化测试，发现租户权限隔离漏洞
    QA->>Engine: MCP assign_task(to=Dev, blockSelf=true, reason="waiting_for_fix")
    Engine->>DB: QA 状态 -> waiting(等待修复)；Dev 事件入队
    Engine-->>Human: IPC 推送状态栏：PM候命 / 架构候命 / 研发执行中 / 测试等待修复
    Engine->>Dev: 唤醒研发修复缺陷（状态 -> running）
    Dev->>Engine: MCP update_task_status(completed, commitSha)
    Engine->>QA: 自动唤醒处于 waiting_for_fix 的 QA 复测，完成后触发 OS 桌面通知
```

---

## 2. 统一 Runtime 适配层设计（`runtime-core`）

### 2.1 抽象接口与归一化事件模型

```ts
export type RuntimeKind = "codex" | "claude";

export interface RuntimeExecutionInput {
  runId: string;
  teamId: string;
  agentId: string;
  sessionId: string | null;       // null 表示首次启动；非空表示 resume
  systemPrompt: string;
  prompt: string;                 // ContextBuilder 组装后的增量输入
  model?: string;
  cwd: string;                    // 独立 Git Worktree 绝对路径
  accessMode: "read_only" | "read_write";
  mcpServerUrl: string;           // http://127.0.0.1:<port>/mcp
  mcpAuthToken: string;           // 短期 HMAC Token，绑定 teamId/agentId/taskId/runId
  apiKey?: string;                // 从 OS Keychain 解密注入，不落盘
  allowedSkills: string[];
  timeoutSeconds: number;
  abortSignal: AbortSignal;
}

export type RuntimeEvent =
  | { type: "session_ready"; sessionId: string }
  | { type: "thinking_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; callId: string; toolName: string; argsSummary: string }
  | { type: "tool_call_end"; callId: string; toolName: string; ok: boolean; outputSummary: string }
  | {
      type: "approval_required";
      approvalId: string;
      actionType: "shell_exec" | "file_write" | "git_push" | "external_api" | "custom";
      title: string;
      payload: Record<string, unknown>;
    }
  | { type: "usage_report"; inputTokens: number; outputTokens: number; costUsd?: number }
  | { type: "completed"; finalText: string; sessionId: string }
  | { type: "failed"; code: string; message: string; recoverable: boolean };

export interface AgentRuntimeAdapter {
  readonly kind: RuntimeKind;
  execute(input: RuntimeExecutionInput): AsyncIterable<RuntimeEvent>;
  respondApproval(runId: string, approvalId: string, approved: boolean, note?: string): Promise<void>;
  cancel(runId: string): Promise<void>;
}
```

### 2.2 Codex Adapter（`packages/runtime-codex`）
- **底层接入**：接入 `@openai/codex-sdk`（支持 App Server 持久化会话与审批事件桥接）。
- **会话持久化与恢复**：
  - 首次执行 `startThread({ workingDirectory: input.cwd, ... })` 获取 `thread.id` 写入 `agents.session_id`。
  - 后续唤醒直接调用 `resumeThread(input.sessionId)`。
- **权限、原生 Subagent 与沙箱映射**：
  - `read_only`：`sandboxMode: "read-only"`；`read_write`：`sandboxMode: "workspace-write"`，限定在独立 Worktree 内。
  - 按 `agent.allowNativeSubagents` 显式注入 `config.features.multi_agent`，并将 Codex `collab_tool_call` / subagent 事件归一化为 `[subagent]` 前缀的 `tool_call_start`/`tool_call_end` 折叠步骤。
- **协作工具与审批**：挂载本机 `mcp-nexo`；审批事件通过挂起 `Promise` + `approval_required` 事件交由人类在桌面端审批（退居后台时弹出系统通知）。

### 2.3 Claude Adapter（`packages/runtime-claude`）
- **底层接入**：接入 `@anthropic-ai/claude-agent-sdk` 的进程内 `query()` API。
- **会话持久化与恢复**：首次记录 `session_id`，唤醒时通过 `options.resume = input.sessionId` 与 `options.cwd = input.cwd` 续跑。
- **权限、原生 Subagent 与高危拦截**：
  - `read_only` + `allowNativeSubagents=false`（如 Chief/PM）：仅放行 `["Read", "Glob", "Grep", "mcp__nexo__*"]`；
  - `read_only` + `allowNativeSubagents=true`（如架构师）：放行 `Agent`/`Task` 并通过 `options.agents` 注入只读 `researcher` 子代理（仅允许 `Read`/`Glob`/`Grep`），支持并行检索且绝不越权写文件；
  - `read_write` + `allowNativeSubagents=false`：通过 `disallowedTools: ["Agent", "Task"]` 显式关闭原生 Subagent；开启时完整保留 Claude Code 原生 Subagent 并透传 `CLAUDE_CODE_SUBAGENT_MODEL`，同时将 `Agent`/`Task` 调用归一化为 `[subagent]` 折叠步骤。
  - `canUseTool` 钩子：拦截危险 Shell 命令（`rm -rf`、`DROP TABLE`、`git push --force`、修改敏感文件等），挂起回调并发出 `approval_required` 事件。
- **Shell 环境变量兼容（macOS/Windows 桌面端关键细节）**：
  - 桌面应用从 Finder/启动台双击启动时，不会自动加载用户的 `~/.zshrc` / `~/.bash_profile` `PATH`（常导致找不到 `git`、`node`、`pnpm`、`python`）。
  - Engine 进程启动时执行一次登录 Shell 环境变量探测（`fix-path` 策略），确保子 Agent 能无缝调用本机已安装的开发工具链。

### 2.4 CC Switch 供应商只读解析（`packages/provider-ccswitch`）
- **零冲突只读访问**：每次查询以 `new DatabaseSync("~/.cc-switch/cc-switch.db", { readOnly: true })` 短连接打开并立即关闭，绝不写入 CC Switch 数据库、绝不长期占用 WAL 锁。
- **双格式精准映射**：
  - `app_type = 'claude'`：解析 `settings_config.env`（`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_MODEL` 及默认 Sonnet/Opus/Haiku 模型映射）注入 Claude Agent SDK `options.env`；
  - `app_type = 'codex'`：解析 `settings_config.auth.OPENAI_API_KEY` 与 `settings_config.config` TOML 中的 `model`、`model_provider`、`model_reasoning_effort` 与 `[model_providers.*].base_url` 注入 Codex SDK `apiKey` / `baseUrl` / `config`。
- **三级优先级与脱敏**：支持 `cc-switch:active`（跟随 `is_current = 1`）、`cc-switch:<id>`（单 Agent 独立绑定）与 `nexo:manual`（回退 OS Keychain / 环境变量）；IPC 传给 Renderer 的 `ProviderProfile` 严格剔除所有密钥明文，仅暴露 `hasCredentials` 布尔状态。

### 2.5 候命态资源回收
- 每轮执行完成或中止后立即释放 SDK 执行句柄与内存流，仅保留 SQLite 元数据与引擎磁盘会话文件，保障多 Agent 长期候命时内存与 CPU 占用极低、模型推理成本为零。

---

## 3. Agent Manager 控制面、混合路由与本地持久化队列

### 3.1 混合路由算法（1 位人类 × N 位 Agent）

```ts
export function resolveTargetsForHumanMessage(team: Team, content: string, agents: Agent[]): RoutingDecision {
  const mentioned = parseMentionedAgents(content, agents);

  // 原则二：显式 @ 某 Agent -> 直达，跳过 Chief
  if (mentioned.length > 0) {
    return { mode: "direct", targetAgentIds: mentioned.map((a) => a.id) };
  }

  // 原则一：未显式 @ -> 走默认协调者（role_lead 或 dedicated_chief）
  if (team.coordinatorMode !== "manual_only" && team.coordinatorAgentId) {
    return { mode: "coordinator", targetAgentIds: [team.coordinatorAgentId] };
  }

  // manual_only 模式 -> 提示人类 @ 指定成员
  return { mode: "none", targetAgentIds: [], systemHint: "当前为纯手动模式，请使用 @角色名 指定执行 Agent。" };
}
```

- **Agent 间交接**：优先走 `assign_task` 结构化派单；若仅在回复文本中写了 `@角色名`，Router 自动兜底解析创建轻量任务，并按 `(runId, targetAgentId)` 去重防双唤醒。

### 3.2 本地持久化事件队列（替代 Redis Streams）

面向单机桌面应用，使用 **SQLite WAL 模式表 `agent_queue_events` + 内存调度循环**，零外部依赖且具备崩溃恢复能力：
- **入队**：写入 `agent_queue_events(agent_id, priority, payload_json, status='pending')` 后，立即通过内存 `EventEmitter` 触发 `scheduler.kick(agentId)`（零轮询延迟）。
- **单并发串行保证**：内存维护 `activeRuns: Map<agentId, ActiveRunHandle>`；同一 Agent 同时最多运行 1 个任务，其余事件在表中按 `priority DESC, id ASC` 排队。
- **应用意外退出恢复**：Engine 启动时扫描 `status = 'processing'` 的残留事件与 `status = 'running'` 的 Agent，将其安全重置为 `idle`（或按配置提示人类一键续跑），防止死锁卡死在「执行中」。
- **人类紧急打断**：点击暂停/打断 → 调用 `adapter.cancel(runId)` → 标记当前事件 `cancelled` → 将新指令以 `priority = 100` 插入队头立即执行。

### 3.3 防无限循环与风控拦截器（Guardrail Pipeline）

| 闸门 | 默认阈值 | 触发后行为 |
| :--- | :--- | :--- |
| **Max Hops（调用深度）** | `10` 跳 | 拦截派单，推送 `guardrail.triggered` 与系统通知 |
| **Max Ping-Pong（双人打回）** | `3` 次 | 熔断打回链；若有 Chief/Lead 则以 `bypassHopGuard=true, allowAssignTask=false` 唤醒一次总结分歧请人类拍板 |
| **Budget Cap（预算上限）** | 按团队日预算/单任务上限 | 80% 提示预警；100% 置为 `paused` 挂起待人类确认扩容 |
| **Execution Timeout（超时）** | `600s` | `AbortController` 强杀子进程并置为 `error` |

---

## 4. 跨引擎协作原语（`packages/mcp-nexo`）

Engine 进程启动时在 `127.0.0.1` 绑定一个随机空闲端口启动内建 HTTP/SSE MCP Server（如 `http://127.0.0.1:49152/mcp`），每次唤醒签发短期 `runId` HMAC Token 以强校验调用者身份。

| Tool | 输入参数（核心字段） | 服务端执行逻辑 |
| :--- | :--- | :--- |
| `list_agents` | 无 | 返回团队所有 Agent 的身份、角色、引擎、状态与能力 |
| `get_agent_status` | `{ agentId }` | 返回目标 Agent 当前状态、等待原因与队列长度 |
| `send_message` | `{ content, mentions?: string[] }` | 写入 `messages` 并经 IPC 推送渲染层；必要时按去重规则触发唤醒 |
| `assign_task` | `{ toAgentId, title, description, acceptanceCriteria?, branch?, commitSha?, blockSelf?: boolean, waitingReason? }` | 过 Guardrail → 写 `tasks` → 生成群聊交接消息 → 若 `blockSelf` 则轮次结束后切 `waiting` → 推入目标队列 |
| `update_task_status` | `{ taskId, status, summary, branch?, commitSha? }` | 更新任务状态；若完成且发起方正在阻塞等待该任务，自动入队唤醒发起方 |
| `escalate_to_coordinator` | `{ reason, summary, options?: string[] }` | 唤醒 Chief/Lead 仲裁总结；无协调者时直接弹出决策卡片与 OS 通知 |
| `read_shared_memory` | `{ query, category?, topK?: number }` | 执行 `sqlite-vec` 向量 + `FTS5` 混合检索返回 Top-K |
| `write_shared_memory` | `{ category, title, content, memoryId?, reason? }` | 默认立即生效并记录版本快照与检索索引；若目标已由人类锁定（或团队开启严格审核模式），则提交待确认修订建议 |

---

## 5. 跨引擎上下文组装与三层记忆实现

### 5.1 增量上下文组装器（`ContextBuilder`）
1. **增量群聊消息**：拉取 `messages` 中 `team_id = ? AND seq > agent.last_read_seq` 的消息（估算超 `8,000` Token 时保留最近 20 条全文、其余折叠为摘要）。
2. **结构化任务载荷**：注入本次指派 `Task` 的目标、验收标准、上游分支与 `commitSha`。
3. **混合共享记忆召回**（各检索路径均只返回当前团队的生效版本，版本及审核规则见[共享记忆管理规划](./agent-memory-management.md)）：
   - 若用户配置了 Embedding 模型（如 OpenAI `text-embedding-3-small`），使用 `sqlite-vec` 语义检索 + `FTS5` 关键词检索做 Reciprocal Rank Fusion（RRF）召回 Top-5；
   - **离线/无 Embedding Key 降级**：自动无缝退化为 SQLite `FTS5` BM25 全文检索 + 最近高频架构记忆，确保零额外配置也能稳定跨引擎共享记忆。
4. **推进游标**：提交唤醒后更新 `agents.last_read_seq`。

### 5.2 原生 Session 压缩与轮换
- 监控 `usage_report.inputTokens`，超过阈值（默认 `120,000`）或人类手动点击「重置会话」时，将关键认知提炼写入共享记忆（标记 `ai_unverified` 便于人工复核纠偏，不覆盖已锁定条目）并清空 `agents.session_id`，下次唤醒以干净 Session 无缝衔接。

---

## 6. 本地数据库 Schema 设计（SQLite WAL + `sqlite-vec` + `FTS5`）

数据库文件路径：`~/.nexo/nexo.db`（开启 `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`）。

```sql
-- 1. 团队窗体（固定 1 位人类 × N 位 Agent）
CREATE TABLE teams (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  repo_path            TEXT NOT NULL,
  default_branch       TEXT NOT NULL DEFAULT 'main',
  coordinator_mode     TEXT NOT NULL DEFAULT 'role_lead'
                       CHECK (coordinator_mode IN ('role_lead', 'dedicated_chief', 'manual_only')),
  coordinator_agent_id TEXT NULL,
  budget_policy_json   TEXT NOT NULL DEFAULT '{"dailyUsdLimit":20,"maxHops":10,"maxPingPong":3}',
  archived_at          INTEGER NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

-- 2. 持久化 Agent 身份与状态
CREATE TABLE agents (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  role                 TEXT NOT NULL,
  is_coordinator       INTEGER NOT NULL DEFAULT 0,
  avatar_icon          TEXT NOT NULL DEFAULT 'bot',
  accent_color         TEXT NOT NULL DEFAULT '#22c55e',
  system_prompt        TEXT NOT NULL,
  runtime              TEXT NOT NULL CHECK (runtime IN ('codex', 'claude')),
  model                TEXT NULL,
  session_id           TEXT NULL,
  last_read_seq        INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL DEFAULT 'idle'
                       CHECK (status IN ('idle', 'running', 'waiting', 'paused', 'error')),
  waiting_reason       TEXT NULL
                       CHECK (waiting_reason IN ('waiting_for_fix', 'waiting_for_approval', 'waiting_for_dependency')),
  waiting_task_id      TEXT NULL,
  worktree_path        TEXT NULL,
  worktree_branch      TEXT NULL,
  access_mode          TEXT NOT NULL DEFAULT 'read_only' CHECK (access_mode IN ('read_only', 'read_write')),
  skills_json          TEXT NOT NULL DEFAULT '[]',
  budget_config_json   TEXT NOT NULL DEFAULT '{"maxTokensPerTask":200000,"maxTurnsPerTask":30,"timeoutSeconds":600}',
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE (team_id, name)
);

-- 3. 群聊消息
CREATE TABLE messages (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  seq                  INTEGER NOT NULL,
  client_msg_id        TEXT NULL,
  sender_type          TEXT NOT NULL CHECK (sender_type IN ('human', 'agent', 'system')),
  sender_agent_id      TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  content              TEXT NOT NULL,
  mentions_json        TEXT NOT NULL DEFAULT '[]',
  task_id              TEXT NULL,
  metadata_json        TEXT NOT NULL DEFAULT '{}',
  created_at           INTEGER NOT NULL,
  UNIQUE (team_id, seq),
  UNIQUE (team_id, client_msg_id)
);

-- 4. 结构化任务单
CREATE TABLE tasks (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  root_request_id      TEXT NOT NULL,
  parent_task_id       TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  creator_type         TEXT NOT NULL CHECK (creator_type IN ('human', 'agent')),
  creator_agent_id     TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  assignee_agent_id    TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title                TEXT NOT NULL,
  description          TEXT NOT NULL,
  acceptance_criteria  TEXT NULL,
  status               TEXT NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'in_progress', 'waiting', 'completed', 'blocked', 'cancelled')),
  blocks_creator       INTEGER NOT NULL DEFAULT 0,
  hop_count            INTEGER NOT NULL DEFAULT 0,
  ping_pong_count      INTEGER NOT NULL DEFAULT 0,
  source_branch        TEXT NULL,
  output_branch        TEXT NULL,
  output_commit_sha    TEXT NULL,
  result_summary       TEXT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

-- 5. 本地持久化 Agent 唤醒队列（替代 Redis Streams）
CREATE TABLE agent_queue_events (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  event_type           TEXT NOT NULL CHECK (event_type IN ('human_message', 'task_assigned', 'task_callback', 'escalation')),
  priority             INTEGER NOT NULL DEFAULT 10,
  payload_json         TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processing', 'done', 'failed', 'cancelled')),
  attempts             INTEGER NOT NULL DEFAULT 0,
  error_message        TEXT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

-- 6. 执行明细与成本审计
CREATE TABLE execution_runs (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id              TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  runtime              TEXT NOT NULL CHECK (runtime IN ('codex', 'claude')),
  runtime_session_id   TEXT NULL,
  status               TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled', 'timeout')),
  input_tokens         INTEGER NOT NULL DEFAULT 0,
  output_tokens        INTEGER NOT NULL DEFAULT 0,
  cost_usd             REAL NOT NULL DEFAULT 0,
  duration_ms          INTEGER NULL,
  error_summary        TEXT NULL,
  started_at           INTEGER NOT NULL,
  finished_at          INTEGER NULL
);

-- 7. 项目级共享记忆（支持 FTS5 + sqlite-vec 混合检索）
CREATE TABLE memory_entries (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  category             TEXT NOT NULL CHECK (category IN ('architecture_decision', 'api_contract', 'bug_postmortem', 'coding_standard', 'general')),
  title                TEXT NOT NULL,
  content              TEXT NOT NULL,
  author_agent_id      TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  version              INTEGER NOT NULL DEFAULT 1,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE VIRTUAL TABLE memory_entries_fts USING fts5(
  memory_id UNINDEXED,
  team_id UNINDEXED,
  title,
  content
);

-- 当启用 Embedding 时加载 sqlite-vec 虚拟表（1536 维，余弦距离）
CREATE VIRTUAL TABLE memory_entries_vec USING vec0(
  memory_id TEXT PRIMARY KEY,
  embedding FLOAT[1536] distance_metric=cosine
);

-- 8. 高危操作人类审批单
CREATE TABLE approval_requests (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id              TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  run_id               TEXT NOT NULL REFERENCES execution_runs(id) ON DELETE CASCADE,
  action_type          TEXT NOT NULL,
  title                TEXT NOT NULL,
  payload_json         TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  decision_note        TEXT NULL,
  created_at           INTEGER NOT NULL,
  decided_at           INTEGER NULL
);

-- 9. 通知通道配置（默认内置 1 条 native 记录，支持扩展多条 ntfy / 通用 webhook）
CREATE TABLE notification_channels (
  id                     TEXT PRIMARY KEY,
  name                   TEXT NOT NULL,
  type                   TEXT NOT NULL CHECK (type IN ('native', 'ntfy', 'webhook')),
  enabled                INTEGER NOT NULL DEFAULT 1,
  events_json            TEXT NOT NULL DEFAULT '["approval_required","guardrail_triggered","agent_escalated","task_completed","agent_error"]',
  config_json            TEXT NOT NULL DEFAULT '{}', -- url, method, customHeaders(非敏感), priorityMap, onlyWhenUnfocused, onlyWhenIdleSeconds, redactBody
  secret_key_ref         TEXT NULL,                  -- 指向 safeStorage 加密存储中的敏感鉴权 Token/Header 键名
  last_status            TEXT NULL CHECK (last_status IN ('ok', 'failed')),
  last_error             TEXT NULL,
  last_sent_at           INTEGER NULL,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);

-- 10. 通知发送历史（保留最近 N 条便于设置页排障）
CREATE TABLE notification_logs (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id             TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  event_type             TEXT NOT NULL,
  team_id                TEXT NULL,
  title                  TEXT NOT NULL,
  ok                     INTEGER NOT NULL,
  http_status            INTEGER NULL,
  error_message          TEXT NULL,
  created_at             INTEGER NOT NULL
);

-- 关键索引
CREATE INDEX idx_messages_team_seq ON messages(team_id, seq DESC);
CREATE INDEX idx_tasks_team_status ON tasks(team_id, status);
CREATE INDEX idx_tasks_root_request ON tasks(root_request_id);
CREATE INDEX idx_queue_agent_pending ON agent_queue_events(agent_id, status, priority DESC, id ASC);
CREATE INDEX idx_runs_team_started ON execution_runs(team_id, started_at DESC);
CREATE INDEX idx_approvals_team_pending ON approval_requests(team_id) WHERE status = 'pending';
```

---

## 7. 桌面端类型安全 IPC 通信契约

Renderer 通过 `preload` 暴露的 `window.nexo` 与 Main / Engine 通信，所有通道共享 `packages/shared` 中的 TypeScript 类型定义（零手写字符串拼错风险）。

### 7.1 Invoke 命令通道（Renderer → Main/Engine）
| 命名空间与方法 | 说明 |
| :--- | :--- |
| `os.pickRepoFolder()` | 调起原生文件夹选择器并校验是否为合法 Git 仓库 |
| `os.openExternal(target, path)` | 在 VS Code / Cursor / 终端 / Finder 中打开指定 Worktree |
| `settings.saveApiKey(provider, key)` | 经 `safeStorage.encryptString` 加密后存入本地配置 |
| `team.list()` / `team.create(dto)` / `team.update(teamId, patch)` | 团队与协调模式管理（支持一键预设模板） |
| `team.openInNewWindow(teamId)` | 将指定团队拆分为独立桌面窗体 |
| `agent.create(teamId, dto)` / `agent.update(agentId, patch)` | 增改 Agent 配置 |
| `agent.pause(agentId)` / `agent.resume(agentId)` / `agent.cancel(agentId)` / `agent.resetSession(agentId)` | 生命周期干预与会话重置 |
| `chat.getSnapshot(teamId)` / `chat.listMessages(teamId, beforeSeq?)` | 拉取当前窗体消息、Agent 状态与待审批列表 |
| `chat.sendMessage(teamId, content, opts?)` | 发送人类指令（支持 `interruptAgentId` 高优先级打断） |
| `workspace.getDiff(agentId)` / `workspace.mergeBranch(taskId)` | 获取独立 Worktree Diff 与确认合入分支 |
| `approval.decide(approvalId, approved, note?)` | 批准或拒绝高危操作 |
| `memory.list(teamId)` / `memory.delete(id)` / `metrics.getSummary(teamId)` | 记忆管理与费用统计 |
| `notifications.listChannels()` / `notifications.upsertChannel(dto)` / `notifications.deleteChannel(id)` | 管理原生通知偏好与远程 Webhook（ntfy/通用）通道 |
| `notifications.testChannel(id)` / `notifications.listLogs(limit?)` | 一键发送测试通知与查看最近发送日志 |

### 7.2 实时事件流推送（Engine → Main → 所有订阅该 `teamId` 的 Renderer 窗体）
- `event:message.created`：新消息（人类/Agent/系统卡片）落库广播
- `event:run.stream.delta`：`{ runId, agentId, kind: "thinking" | "text" | "tool_start" | "tool_end", payload }`（高频文本流在 Engine 侧按 `30ms` 节流合并帧，避免 IPC 洪峰）
- `event:agent.status.updated`：`{ teamId, agentId, status, waitingReason, queueDepth, activeTaskId }`（实时刷新底部状态栏与左侧导航角标）
- `event:task.updated`：任务状态与产物分支刷新
- `event:approval.requested`：弹出群聊审批卡片；若主窗口失焦或最小化，Main 进程同步触发 OS 原生通知
- `event:guardrail.triggered`：触发熔断/预算预警通知

### 7.3 前端 UI 架构与 shadcn/ui 组件映射（`apps/desktop/src/renderer`）

Renderer 层采用 **React + Tailwind CSS v4 + shadcn/ui（New York 风格，默认 `dark` 主题）+ Lucide Icons + Zustand**：

| 业务区域 | 选用 shadcn/ui 组件 | 技术实现要点 |
| :--- | :--- | :--- |
| **三栏工作台骨架** | `ResizablePanelGroup`、`ResizablePanel`、`ResizableHandle` | 持久化面板宽度至本地设置，支持一键折叠左右栏 |
| **群聊时间线与气泡** | `ScrollArea`、`Card`、`Badge`、`Collapsible` | 执行步骤与工具调用默认以 `Collapsible` 折叠；流式文本使用 Zustand 细粒度 selector 避免整表重渲染 |
| **底部常驻 Agent 状态栏** | `Separator`、`Tooltip`、`Badge`、`DropdownMenu` | 与 `event:agent.status.updated` 实时绑定，点击打开右侧抽屉，右键菜单支持暂停/重置会话/打开 Worktree |
| **`@Mention` 输入与命令面板** | `Command`、`Popover`、`Textarea`、`Button` | 输入 `@` 触发浮层角色补全；`Cmd/Ctrl + K` 唤起全局 `CommandDialog` 快捷导航 |
| **审批卡片与危险确认** | `Alert`、`Card`、`AlertDialog`、`Sonner`（Toast） | 审批通过/驳回带乐观 loading 态；预算 80% 预警通过 `Sonner` 轻量提示 |
| **右侧详情抽屉与设置** | `Tabs`、`Dialog`、`Sheet`、`Switch`、`Select` | 承载 Live Stream、任务树、Worktree Diff 对比、共享记忆管理、API Key 及通知 Webhook 配置表单 |

### 7.4 通知分发服务设计（Electron 原生通知 + 远程 Webhook / ntfy）

通知分发器（`NotificationDispatcher`）运行于 Electron Main 进程，订阅 Engine 发出的标准化事件，采用**完全异步、非阻塞**机制（任何推送超时或失败绝不影响 Agent 主执行流）：

```ts
export type NotifyEventType =
  | "approval_required"
  | "guardrail_triggered"
  | "agent_escalated"
  | "task_completed"
  | "agent_error";

export interface NexoNotificationEvent {
  eventType: NotifyEventType;
  severity: "high" | "normal";
  teamId: string;
  teamName: string;
  agentId?: string;
  agentName?: string;
  title: string;           // 脱敏摘要标题，如 "[AI 软件开发团队] 研发工程师请求审批"
  body: string;            // 简短摘要（redactBody=true 时不包含代码或敏感命令原文）
  targetMessageId?: string;
  approvalId?: string;
  timestamp: string;       // ISO 8601
}
```

#### 1. 本地通道：Electron 原生通知（默认启用）
- 通过 `BrowserWindow.getFocusedWindow()` 判断焦点状态：当配置 `onlyWhenUnfocused = true` 且用户正在浏览该团队窗口时静默跳过弹窗，仅保留群聊内卡片。
- 调用 `new Notification({ title, body, urgency })` 发送原生通知，并更新 Tray / Dock 未读计数；监听 `notification.on("click")` 恢复并聚焦对应 `teamId` 窗体，通过 IPC 通知 Renderer 定位到 `targetMessageId` 或审批抽屉。

#### 2. 远程通道：可配置 Webhook（ntfy 预设 + 通用 JSON）
- **空闲检测防双重打扰**：调用 Electron `powerMonitor.getSystemIdleTime()` 获取系统闲置秒数；若通道配置了 `onlyWhenIdleSeconds > 0` 且当前闲置时长未达阈值，则跳过本次远程推送（设为 `0` 则始终推送）。
- **ntfy 预设适配器**：
  - 向用户配置的 Topic URL（如 `https://ntfy.sh/nexo-my-topic` 或自建地址）发起 `POST`，正文为纯文本 `body`，并映射原生 HTTP Headers：
    - `Title`: `event.title`
    - `Priority`: `high` → `4`（High），`normal` → `3`（Default）
    - `Tags`: 按事件映射（如 `approval_required` → `warning,lock`、`task_completed` → `white_check_mark`、`agent_error` → `rotating_light`）
    - `Authorization`: 可选 `Bearer <decryptedToken>`（从 `safeStorage` 实时解密）
- **通用 JSON Webhook 适配器**：
  - 支持对接 Bark、飞书/钉钉/Slack 机器人、Pushover 或自定义中转服务。
  - 默认以 `POST` + `Content-Type: application/json` 发送标准 `NexoNotificationEvent` JSON 载荷；支持自定义 Headers（如鉴权密钥）及可选 `X-Nexo-Signature: sha256=<hmac>` 防伪签名。
- **超时、重试与排障**：
  - 单次 HTTP 请求超时 `8s`；遇到网络错误或 `5xx` 最多执行 2 次指数退避重试（`2s`、`6s`）；
  - 结果写入 `notification_logs` 并更新 `notification_channels.last_status`，在设置页展示健康状态并支持「发送测试通知」即时联调。

---

## 8. Git Worktree 隔离与本机文件布局

### 8.1 本机目录布局（`~/.nexo/`）
```text
~/.nexo/
├── nexo.db                        # SQLite 主库（WAL 模式）
├── secrets.enc.json               # 经 Electron safeStorage 加密的 API Keys
├── logs/                          # 结构化全链路运行日志（按日滚动）
└── workspaces/
    └── {teamId}/
        ├── dev-{shortId}/         # 研发工程师独立 Worktree（分支 nexo/dev/{taskId}）
        └── qa-{shortId}/          # 测试工程师独立 Worktree（自动 sync 研发交付分支）
```

### 8.2 跨角色分支交接与磁盘治理
- **读写分离**：`read_only` 角色（PM、架构师）直接只读访问主仓库路径，不复制 Worktree；`read_write` 角色自动创建独立 Worktree。
- **交接同步（`checkoutTaskBranch`）**：研发提交 `nexo/dev/t-101` 后派单给测试，Engine 唤醒测试前自动在其 Worktree 中执行 `git fetch` 并 checkout 目标 Commit，保证测试环境干净无脏文件。
- **磁盘空间治理**：提供 Worktree 磁盘占用展示与「一键归档/清理闲置 Worktree」（执行 `git worktree remove --force` + `git worktree prune`），避免多个项目的 `node_modules` 撑爆本机硬盘。
- **沙箱渐进演进**：MVP 阶段使用 Worktree + Runtime 原生沙箱（Codex `workspace-write` / Claude `canUseTool` 拦截）；P1 提供可选本机 Docker Desktop 容器隔离开关。

---

## 9. 安全、打包分发与可观测性

### 9.1 安全设计
- **Renderer 严格沙箱**：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`，渲染层仅能调用 `preload` 显式暴露的最小 API。
- **系统级密钥保护**：API Key 经 `electron.safeStorage` 调用 macOS Keychain / Windows DPAPI 加密；绝不写入 SQLite 或明文 JSON，且不透传无关环境变量给子 Agent Shell。
- **本机回环校验**：内建 `mcp-nexo` 仅绑定 `127.0.0.1` 随机端口并强制校验每轮 `runId` 签名 Token。

### 9.2 打包分发与运行前提
- 使用 `electron-builder` 构建：
  - macOS：Apple Silicon (`arm64`) / Intel (`x64`) `.dmg`（预留代码签名与公证配置）
  - Windows：`x64` NSIS 安装包 (`.exe`)
- 首次启动引导向导（Onboarding）自动检测本机环境：
  1. `git` 版本与可用性检测；
  2. OpenAI（Codex）与 Anthropic（Claude）API Key / 本地 CLI 认证状态检测；
  3. 选择首个本机 Git 仓库并一键生成默认「AI 软件开发团队」模板。

### 9.3 全链路追踪
- 每条人类需求生成 `rootRequestId`，贯穿 `messages`、`tasks`、`agent_queue_events`、`execution_runs` 与本地 JSONL 日志，方便在桌面端抽屉回放完整跨引擎协作轨迹。

---

## 10. Day 1–2 前置验证清单（PoC 必测项）

进入全面开发前，优先用最小脚本在 Electron `utilityProcess` 环境下验证以下 4 项关键能力：
1. **Codex SDK 会话恢复 + 本机 MCP 挂载**：验证 `startThread` → 释放句柄 → `resumeThread` 记忆连续性，以及成功调用本机 `127.0.0.1` 的 `mcp-nexo` 工具。
2. **Claude Agent SDK 会话恢复 + `canUseTool` 异步审批挂起**：验证 `query({ resume })` 续跑及挂起等待人工审批 Promise 的稳定性。
3. **跨引擎双向闭环**：自动化验证 `Claude（架构） -> assign_task -> Codex（研发） -> update_task_status -> Claude` 零人工干预跑通。
4. **原生模块打包验证**：验证 `better-sqlite3`、`sqlite-vec` 与两大 SDK 在 Electron `utilityProcess` 及打包后 `asar.unpacked` 环境下的加载与 `AbortController` 进程干净回收。
