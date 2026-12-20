<div align="center">
  <img src="./docs/brand/nexo-icon.svg" alt="Nexo Logo" width="80" height="80" />
  <h1>Nexo</h1>
  <p><strong>本地优先的异构多智能体桌面协作平台（Local-First Multi-Agent Desktop OS）</strong></p>
  <p>将 <strong>Claude Code</strong> 与 <strong>Codex</strong> 等异构 Agent Runtime 接入同一个桌面工作台，让 <strong>1 位人类指挥官 × N 位常驻 Agent</strong> 直接在本机 Git 仓库上按需唤醒、分工协作、隔离开发与交叉验证。</p>
</div>

---

## 核心特性

- **异构双引擎透明协作**：统一封装 `@anthropic-ai/claude-agent-sdk`（Claude Code）与 `@openai/codex-sdk`（Codex），支持按角色自由组合引擎、模型、读写权限与原生 Subagent 开关；未配置真实 API 凭证时自动进入内置 **Demo 模式**，开箱体验完整协作闭环。
- **混合路由与最小必要协作**：
  - 内置 `role_lead`（角色兼任 Lead）、`dedicated_chief`（独立 Chief 统筹）与 `manual_only`（纯手动 `@`）三种协调模式。
  - 遵循「显式 `@角色` 直达、未 `@` 走默认协调者、同级任务直连交接、异常/终态升级协调者」原则，并支持 `allowHandoff` / `maxRemainingHops` 与 `/quick` 轻量直达，避免简单任务走完长流水线。
- **长期候命与 Git Worktree 隔离**：
  - Agent 持久化保留身份、原生 Session 与上下文，空闲态零模型推理消耗，收到 `@mention`、任务指派或回调时自动唤醒恢复。
  - 写权限 Agent 自动挂载独立 Git Worktree 分支，支持跨角色分支同步、工作区 Diff 审阅、在外部 IDE/终端/Finder 中打开，杜绝并发修改冲突。
- **三层记忆与共享记忆治理**：
  - 结合「L1 引擎私有 Session + L2 群聊与任务账本 + L3 SQLite FTS5 项目共享记忆」，打破跨引擎上下文断层。
  - AI 写入默认即时生效（标注 `AI 生成 · 待复核`），人类创建/编辑自动加锁防覆盖；支持一键核验、原地编辑、版本 Diff 对比、一键回滚、软停用以及勘误自动回流通知。
- **Slash Command 体系与 Skills 技能库**：
  - 内置 `/help`、`/status`、`/reset`、`/pause`、`/resume`、`/cancel`、`/cost`、`/memory`、`/quick` 命令与输入自动补全。
  - 自动发现并复用项目级、Nexo 目录与用户级的自定义命令和 Skills（兼容 `.claude/`、`.codex/`、`.agents/` 目录约定）。
- **CC Switch 只读集成与密钥安全**：
  - 以严格只读方式自动发现本机 `~/.cc-switch/cc-switch.db` 中已配置的 Claude / Codex 供应商，支持「跟随当前激活」或「按 Agent 独立绑定不同供应商」并发运行而不互抢配置。
  - 手动配置的 API Key 与 Webhook 鉴权凭证经 Electron `safeStorage`（macOS Keychain / Windows DPAPI）加密存储。
- **SenseVoice 语音输入**：
  - 支持本地离线识别（基于 `sherpa-onnx-node` + SenseVoice int8 模型，内置 GitHub / HF-Mirror 一键下载）与远端/自建 API（SiliconFlow、本地 FunASR FastAPI、OpenAI 兼容接口）。
- **可观测性、风控审批与双通道通知**：
  - 实时展示每个 Agent 的运行状态、上下文窗口占用率、执行步骤折叠、原始会话日志诊断与 Token/费用统计。
  - 内置最大跳数（Max Hops）、往返打回熔断（Max Ping-Pong）、单轮超时、预算控制与高危操作人类审批。
  - 支持多团队独立桌面窗体、Markdown 渲染与文件/剪贴板附件、明暗色主题自适应，以及系统原生通知 + 远程 Webhook（内置 `ntfy` 预设与通用 JSON Webhook）。

---

## 系统架构（多智能体协作架构）

```mermaid
flowchart TB
    Human["人类指挥官（群聊指令 / @提及 / /quick / 审批与记忆治理）"]

    subgraph ControlPlane["多智能体调度控制面（Agent Manager）"]
        Router["混合路由引擎（未 @ 走 Chief/Lead · 显式 @ 直达 · 异常升级）"]
        Guard["风控与治理（Max Hops / Ping-Pong 熔断 / 最小必要派单 / 预算与审批）"]
        Queue["Per-Agent 持久化串行队列 & 候命/唤醒状态机"]
        Ctx["ContextBuilder（增量群消息 + 任务载荷 + 共享记忆召回 + 勘误回流）"]
        Router --> Guard --> Queue --> Ctx
    end

    subgraph Agents["异构多智能体团队（统一 AgentRuntimeAdapter 抽象）"]
        subgraph ClaudeSide["Claude Code 引擎（规划 / 推理 / 协调）"]
            PM["Chief / 产品经理（只读 · 默认协调者）"]
            Arch["架构师（只读 · 方案与 ADR 沉淀）"]
        end
        subgraph CodexSide["Codex 引擎（实现 / 调试 / 测试）"]
            Dev["研发工程师（读写 · 独立 Worktree 分支）"]
            QA["测试工程师（读写 · 拉取分支验证 / 阻塞待修）"]
        end
    end

    subgraph Collab["跨引擎协作总线、三层记忆与代码隔离"]
        MCP["内建协作 MCP 原语（assign_task / update_task_status / escalate / memory）"]
        Memory["三层记忆（L1 原生 Session · L2 群聊与任务账本 · L3 FTS5 共享记忆与锁定治理）"]
        Git["Git Worktree 隔离层（写权限 Agent 独立分支开发与跨角色分支交接）"]
    end

    Human -->|发消息 / 审批决策 / 纠偏记忆| Router
    Ctx -->|按需唤醒 & 恢复原生 Session| PM
    Ctx -->|按需唤醒 & 恢复原生 Session| Arch
    Ctx -->|按需唤醒 & 恢复原生 Session| Dev
    Ctx -->|按需唤醒 & 恢复原生 Session| QA

    PM <-->|派单 / 写记忆 / 升级| MCP
    Arch <-->|派单 / 写记忆 / 升级| MCP
    Dev <-->|回调结果 / 写记忆| MCP
    QA <-->|提交缺陷单并等待修复| MCP

    MCP -->|结构化任务与回调事件| Guard
    MCP <-->|读写 & 版本锁定| Memory
    Memory -->|增量上下文 & 生效记忆| Ctx

    PM -.->|只读仓库视图| Git
    Arch -.->|只读仓库视图| Git
    Dev <-->|独立开发分支| Git
    QA <-->|同步交付分支复测| Git

    Guard -.->|高危审批 / 熔断裁决 / 终态汇报| Human
```

**多智能体核心协作闭环：**
- **统一适配与按需唤醒**：不同角色可按专长绑定 Claude Code 或 Codex（以及各自独立的供应商与原生 Subagent 开关）；空闲时释放运行句柄回归 `候命`（零推理消耗），收到指令或任务回调时恢复私有 Session 继续执行。
- **确定性调度与防失控**：路由、串行排队、跳数限制、往返打回熔断、最小必要派单约束（`allowHandoff` / `maxRemainingHops`）与高危审批均由确定性控制面强制执行，避免 Agent 互相循环派单或 Token 失控。
- **跨引擎共享上下文与隔离交付**：异构引擎通过内建 MCP 原语交换结构化任务单，依托三层记忆（私有 Session + 群聊任务账本 + 人类可治理共享记忆）消除上下文断层，并通过独立 Git Worktree 实现多 Agent 并发开发零冲突。

---

## Monorepo 目录结构

```text
nexo/
├── apps/
│   └── desktop/                   # Electron + React 桌面应用（electron-vite / electron-builder）
│       ├── e2e/                   # Playwright Electron 端到端测试
│       ├── resources/             # 应用图标（icns / png / svg）
│       └── src/
│           ├── engine/            # AgentManager、混合路由器与联调测试
│           ├── main/              # Electron 主进程、多窗体、密钥、通知、SenseVoice 语音服务
│           ├── preload/           # 类型安全的 window.nexo IPC Bridge
│           └── renderer/          # 工作台 UI（chat / inspector / memory / settings / team）
├── packages/
│   ├── shared/                    # 共享领域类型、IPC 契约与预设团队模板
│   ├── runtime-core/              # AgentRuntimeAdapter 抽象、Demo 适配器、Skills/Slash/附件/日志解析
│   ├── runtime-claude/            # Claude Agent SDK 适配器
│   ├── runtime-codex/             # OpenAI Codex SDK 适配器
│   ├── mcp-nexo/                  # 内置 127.0.0.1 协作 MCP Server（HMAC Run Token 鉴权）
│   ├── provider-ccswitch/         # CC Switch 数据库严格只读供应商解析器
│   ├── storage-sqlite/            # 基于 node:sqlite 的数据访问层、FTS5 检索、记忆版本治理与队列
│   └── workspace-git/             # Git Worktree 创建、分支交接与 Diff 管理
└── docs/
    ├── PRD.md                     # 产品需求文档
    ├── TDD.md                     # 系统技术设计文档
    ├── agent-memory-management.md # 共享记忆治理与人类干预规划
    └── brand/                     # 品牌 Logo 与图标资源
```

---

## 快速开始

### 环境要求

- **Node.js**：`>= 22.5`（项目使用 Node.js 内置 `node:sqlite`，无需额外编译数据库原生扩展）
- **pnpm**：推荐使用与仓库一致的版本（`pnpm@12.x`，详见 `package.json` 中的 `packageManager`）
- **Git**：用于为写权限 Agent 创建和管理独立 Git Worktree

### 安装与启动

```bash
# 1. 安装依赖
pnpm install

# 2. 启动桌面应用开发模式
pnpm dev
```

首次启动若本地尚无团队数据，Nexo 会自动创建一个默认的 **「AI 软件开发团队」**（绑定当前工作目录），可直接体验协作流程。

### 模型凭证配置（Live 模式）

Nexo 启动时会自动检测凭证状态；若同时具备 Claude 与 Codex 凭证则自动以 **Live 模式** 运行，否则回退为 **Demo 模拟模式**（也可在应用「设置 → 运行时」中随时切换）。支持以下 3 种凭证来源：

1. **自动复用 CC Switch（推荐）**：本机已安装并配置 `~/.cc-switch/cc-switch.db` 时，Nexo 以只读方式自动发现 Claude Code 与 Codex 供应商，支持团队全局跟随激活或按 Agent 独立指定。
2. **应用内手动配置**：打开「设置 → 运行时」填写 Anthropic / OpenAI API Key，经系统钥匙串加密保存。
3. **环境变量**：启动前设置 `ANTHROPIC_API_KEY` 与 `OPENAI_API_KEY`。

---

## 常用脚本与测试

| 命令 | 说明 |
| :--- | :--- |
| `pnpm dev` | 启动 Electron 桌面应用开发模式（含渲染层 HMR） |
| `pnpm build` | 构建 Monorepo 全部 Workspace 与桌面应用产物 |
| `pnpm package:app` | 打包 macOS 桌面应用（`apps/desktop/dist/` 目录） |
| `pnpm typecheck` | 全仓库 TypeScript 类型检查 |
| `pnpm test` | 运行全量 Vitest 单元测试 |
| `pnpm test:watch` | 以监听模式运行 Vitest 单元测试 |
| `pnpm test:e2e` | 构建桌面端并运行 Playwright Electron E2E 测试 |
| `pnpm test:live` | 使用真实 Claude Code + Codex 凭证执行实时联调冒烟测试（`NEXO_LIVE_TEST=1`） |

---

## 团队模板、命令与协作原语

### 预设团队模板

| 模板 | 协调模式 | 成员配置 |
| :--- | :--- | :--- |
| **AI 软件开发团队**（默认） | `role_lead` | 产品经理（Claude · Lead · 只读）、架构师（Claude · 只读）、研发工程师（Codex · 读写）、测试工程师（Codex · 读写） |
| **Chief 统筹研发团队** | `dedicated_chief` | Chief（Claude · 独立协调者 · 只读）+ 产品经理 + 架构师 + 研发工程师 + 测试工程师 |

### 内置 Slash Commands

在聊天输入框中输入 `/` 可触发自动补全：

| 命令 | 参数示例 | 说明 |
| :--- | :--- | :--- |
| `/help` | — | 查看当前团队可用的内置命令、自定义命令与 Skills 清单 |
| `/status` | — | 查看团队成员当前状态、排队任务数与运行模式 |
| `/quick` | `[@Agent] <任务说明>` | 轻量直达模式：限制单步完成或最多转派 1 跳，避免触发完整流水线 |
| `/memory` | `[关键词 \| unverified \| add <分类> <标题> :: <内容>]` | 检索生效记忆、查看 AI 待复核条目或写入人类权威锁定记忆 |
| `/cost` | — | 查看团队累计运行次数、Token 消耗与估算费用 |
| `/reset` | `[@Agent \| --all]` | 重置指定 Agent（默认协调者）或全员的底层原生会话上下文 |
| `/pause` / `/resume` | `[@Agent \| --all]` | 暂停或恢复指定 Agent / 全员执行 |
| `/cancel` | `[@Agent \| --all]` | 仅中止当前正在执行的轮次，不进入暂停态 |

> **自定义命令与 Skills 自动发现**：
> - **自定义命令（`.md`）**：自动扫描 `<repo>/.claude/commands`、`<repo>/.codex/prompts`、`<repo>/.agents/commands`、`~/.nexo/commands` 及用户主目录下对应目录。
> - **Skills（`SKILL.md`）**：自动扫描 `<repo>/.claude/skills`、`<repo>/.agents/skills`、`<repo>/.codex/skills`、`~/.nexo/skills` 及用户主目录下对应目录，并支持在设置中直接管理 Nexo 技能。

### 内置协作 MCP Tools（`packages/mcp-nexo`）

引擎启动时会在 `127.0.0.1` 随机空闲端口启动内建 MCP Server，向 Claude Code 与 Codex 暴露统一的团队协作原语：

- `list_agents` / `get_agent_status`：感知团队成员角色、运行状态与上下文窗口占用
- `send_message`：向群聊发言（纯展示，避免意外唤醒其他成员）
- `assign_task`：创建结构化任务单、指定分支与交接深度并唤醒目标 Agent（支持 `blockSelf` 进入 `waiting_for_fix` / `waiting_for_dependency`）
- `update_task_status`：回传执行进度与交付分支/Commit，并自动唤醒阻塞等待中的上游 Agent
- `escalate_to_coordinator`：将分歧或阻塞升级给 Chief / Lead 仲裁或直达人类决策
- `read_shared_memory` / `write_shared_memory`：读写团队共享记忆（受锁定保护与版本治理策略约束）

---

## 环境变量与本地数据目录

### 常用环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `NEXO_DATA_DIR` | `~/.nexo` | 本地数据库、加密密钥、Worktree、Skills 与语音模型存放根目录 |
| `NEXO_RUNTIME_MODE` | 自动检测 | 强制指定运行模式：`live` 或 `demo` |
| `ANTHROPIC_API_KEY` | — | Anthropic / Claude API Key（未在应用内保存且未使用 CC Switch 时生效） |
| `OPENAI_API_KEY` | — | OpenAI / Codex API Key（未在应用内保存且未使用 CC Switch 时生效） |
| `NEXO_LIVE_TEST` | — | 设为 `1` 以启用 `live-smoke.test.ts` 真实 SDK 联调测试 |

### 本地文件布局（`~/.nexo/`）

```text
~/.nexo/
├── nexo.db              # SQLite 主库（WAL 模式 + FTS5 全文检索）
├── secrets.enc.json     # 经系统钥匙串加密保存的 API Key 与 Webhook Token
├── voice-config.json    # SenseVoice 语音输入配置
├── workspaces/          # 各团队写权限 Agent 的独立 Git Worktree
├── skills/              # Nexo 管理的自定义 Skills
├── commands/            # Nexo 管理的自定义 Slash Commands
└── models/sensevoice/   # 本地 SenseVoice ONNX 语音识别模型（按需下载）
```

---

## 设计文档

- [产品需求文档（PRD）](./docs/PRD.md)
- [系统技术设计文档（TDD）](./docs/TDD.md)
- [共享记忆治理与人类干预规划](./docs/agent-memory-management.md)
