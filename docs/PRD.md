# Nexo 产品需求文档（PRD）—— 异构多智能体桌面协作平台

> **文档状态**：草案 v1.7  
> **更新日期**：2026-12-09  
> **产品形态**：本地优先（Local-First）跨平台桌面应用（macOS / Windows）  
> **技术路线**：方案 C（`@openai/codex-sdk` + `@anthropic-ai/claude-agent-sdk` + 自研 Agent Manager）  
> **参考输入**：[muti-a.md](./muti-a.md)、[群聊协作原型图](./截屏2026-12-08%2019.38.28.png)

---

## 1. 产品概述与定位

### 1.1 产品定位
**Nexo** 是一款定位为 **个人级 Multi-Agent OS（多智能体操作系统）** 的**本地优先桌面应用**，而非简单的多模型聊天套壳工具。

应用内置自研的 **Agent Manager 与本地消息调度层**，将 **Claude Code** 与 **Codex** 等成熟的异构 Agent Runtime 接入同一个桌面协作窗体，让 **1 位人类指挥官** 与拥有不同角色、不同底层引擎、独立工作空间的 **多位 Agent** 直接在本机代码仓库上长期共存、按需唤醒、自主分工与交叉校验。

### 1.2 背景与核心痛点
1. **单一执行引擎存在能力边界**：不同 Agent Runtime 各有所长（例如 Claude Code 擅长需求拆解、架构推理与复杂文档分析；Codex 擅长高吞吐代码实现、自动化测试与 Bug 修复），当前用户只能在多个终端窗口间手工切换。
2. **上下文割裂，人工充当“人肉消息总线”**：不同工具的原生会话不互通，用户需要反复复制粘贴需求、设计稿、报错日志和代码变更。
3. **多 Agent 并发协作风险高**：缺乏统一调度层时，多个 Agent 直接操作同一代码仓库极易产生文件覆盖冲突，且 Agent 互相派单容易陷入死循环或 Token 失控。
4. **常驻 Agent 成本与生命周期难以管理**：用户希望“AI 团队成员”随时在线候命，但不希望空闲时持续产生模型推理费用。

### 1.3 核心价值主张
- **零运维桌面开箱即用**：无需用户安装配置 PostgreSQL、Redis 或云端服务器，安装包启动即可直接选择本机 Git 仓库、复用本机工具链并支持系统托盘候命与原生通知。
- **异构引擎透明协作**：统一封装 Codex SDK 与 Claude Agent SDK，上层业务与群聊体验对底层引擎完全透明。
- **人机同群，自然交接**：以人类熟悉的群聊 + `@提及` + 状态栏模式，实现透明可观测的任务流转与随时人工介入。
- **长期候命，按需唤醒**：Agent 持久化保留身份、工作目录与会话上下文；无任务时处于“候命”态（零模型推理消耗），收到指令或事件后自动唤醒并恢复历史上下文。
- **工程级隔离与治理**：通过本机 Git Worktree 解决多 Agent 写冲突，通过深度/预算/审批风控防止失控循环。

### 1.4 产品边界（Non-Goals）
- **不支持多人类同群协作**：产品定位为 **「1 位人类 × N 位 Agent」** 的个人 AI 团队操作系统；不设计多人类账号体系、多人并发发言路由、人类间闲聊过滤或多人协同审批，确保交互链路极简、路由规则高度确定。
- **不修改底层引擎源码**：不 fork 或魔改 Codex / Claude Code 内部实现。
- **不自研大模型推理循环**：直接复用成熟 Agent Harness 的规划、工具调用与代码编辑能力。
- **MVP 阶段不引入重型编排框架**：初期不引入 LangGraph、AutoGen、CrewAI 等框架，避免过度抽象与调试黑盒。

---

## 2. 目标用户与核心场景

### 2.1 目标用户画像
| 用户类型 | 典型特征 | 核心诉求 |
| :--- | :--- | :--- |
| **独立全栈开发者 / AI 编程重度用户** | 同时订阅/使用 Claude Code 与 Codex | 独自指挥虚拟研发小队，一键从想法推进到可测试代码 |
| **高级工程师 / 技术负责人** | 希望把重复研发环节标准化委派出去 | 一个人统筹需求拆解、架构设计、编码、回归测试全流程，可视化审阅 Diff 与把控质量 |
| **独立创业者 / 一人公司（Solo Founder）** | 缺乏完整研发编制，追求极高交付速度 | 以低成本常驻候命方式运行多角色 AI 团队，按需唤醒投入开发 |

### 2.2 标杆端到端场景：AI 软件开发团队
对应原型图中的 **「AI 软件开发团队（1 位人类 · 4 位 Agent）」**，完整协作闭环如下：

1. **人类发起目标**：用户在群聊中发送需求——*“开发一个支持多租户的 AI 客户管理系统。”*
2. **产品经理（Claude Code）响应与拆解**：系统根据路由规则唤醒产品经理；产品经理拆解 PRD 与功能边界后，在群聊中播报结论并 `@架构师 请设计多租户架构及数据库结构。`，随后回归 **候命** 状态。
3. **架构师（Claude Code）设计与交接**：被 `@` 唤醒，读取群聊上下文与共享记忆，输出基于 PostgreSQL RLS 的多租户架构方案并写入共享文档/记忆，随后 `@研发工程师 请开始开发。`，回归 **候命** 状态。
4. **研发工程师（Codex）编码实现**：被唤醒后在独立的 Git Worktree 分支上完成数据库迁移脚本与核心 API 开发，提交变更并在群聊中 `@测试工程师 请进行测试。`。
5. **测试工程师（Codex）验证与打回修复**：被唤醒后拉取研发分支并执行自动化测试，发现一处租户权限隔离缺陷；测试工程师在群聊中通报问题，并向研发工程师提交结构化修复任务单。此时状态栏实时呈现：
   - 产品经理（Claude Code）：🟢 `候命`
   - 架构师（Claude Code）：🟢 `候命`
   - 研发工程师（Codex）：🔵 `执行中`（正在修复权限缺陷）
   - 测试工程师（Codex）：🟠 `等待修复`（挂起等待研发提交修复后复测）
6. **修复复测与人类验收**：研发修复完成并回传结果 → 测试工程师自动唤醒复测通过 → 通知人类在群聊中审阅 Diff/PR 并确认合入。

---

## 3. 系统架构设计（方案 C：SDK + 自研 Agent Manager）

### 3.1 为什么采用方案 C
| 对比维度 | 方案 A（CLI 相互调用） | 方案 B（MCP 互调） | 方案 C（SDK + 自研 Agent Manager，**选定**） |
| :--- | :--- | :--- | :--- |
| **实现方式** | Shell 相互调用 `codex exec` / `claude -p` | 将对方封装为 MCP Server | 接入官方 SDK，上层自研统一调度与通信层 |
| **会话与状态管理** | 弱，难以持久化与恢复 | 中，偏主从工具调用 | **强**，原生支持 Session 恢复、流式输出与精细状态机 |
| **多 Agent 群聊与治理** | 几乎不支持 | 较难做全局并发、风控与统一观测 | **原生支持**，适合长期演进为多 Agent 平台 |
| **开发成本** | 低 | 中 | 中高（MVP 约 2 周可跑通核心闭环） |

### 3.2 分层架构图（桌面端本地架构）

```mermaid
flowchart TB
    subgraph UI["表现层（桌面应用 Renderer 进程）"]
        Chat["人机协作群聊面板"]
        Roster["实时 Agent 状态栏"]
        Inspector["任务 / Diff / 审批 / 日志抽屉"]
        NativeOS["原生能力（系统通知 / 托盘 / 多窗体 / 文件夹选择）"]
    end

    subgraph IPC["桌面进程通信层（Typed Electron IPC）"]
        Bridge["Invoke 命令通道 + 流式事件推送"]
    end

    subgraph Core["Agent Manager 核心控制面（后台独立进程）"]
        Identity["身份与生命周期管理（候命 / 唤醒 / 恢复）"]
        Router["混合路由与 @Mention 解析"]
        Orchestrator["任务编排与状态机"]
        Guardrails["风控与治理（防循环 / 预算 / 审批）"]
    end

    subgraph Infra["零依赖本地存储与事件层"]
        Bus["本地持久化事件队列（SQLite WAL）"]
        MCPTools["内建协作 MCP Server（127.0.0.1）"]
        DB["SQLite（身份 / 消息 / 任务 / 审计）"]
        Vec["sqlite-vec + FTS5（项目级共享语义记忆）"]
    end

    subgraph Runtime["异构 Runtime 适配层（统一抽象）"]
        CodexAdapter["Codex Adapter（@openai/codex-sdk / App Server）"]
        ClaudeAdapter["Claude Adapter（@anthropic-ai/claude-agent-sdk）"]
    end

    subgraph Sandbox["本机工作空间与隔离层"]
        Worktree["独立 Git Worktree & 分支管理"]
        LocalSandbox["权限白名单与可选 Docker 沙箱（P1）"]
    end

    UI <--> IPC
    IPC <--> Core
    Core <--> Infra
    Core --> Runtime
    Runtime <--> MCPTools
    Runtime --> Sandbox
```

### 3.3 统一 Runtime 适配抽象
屏蔽 `@openai/codex-sdk` 与 `@anthropic-ai/claude-agent-sdk` 的接口差异，向 Agent Manager 暴露统一的生命周期与事件流：
- `startSession(agentConfig, context)`：初始化原生会话，返回 `runtimeSessionId`
- `resumeSession(runtimeSessionId, prompt, attachments)`：唤醒候命 Agent 并注入增量上下文
- `streamEvents()`：统一归一化输出流（思考摘要、工具调用事件、文本流、审批请求事件、完成/错误事件）
- `cancelExecution(executionId)`：支持人工中止、超时强杀与熔断停止
- `respondApproval(approvalId, decision)`：将人类在群聊中的批准/拒绝结果回传至 Runtime（兼容 Codex App Server 审批事件与 Claude Agent SDK 工具拦截回调）

---

## 4. 核心功能模块详解

### 4.1 团队与人机协作群聊（Group Chat Workspace）

#### 4.1.1 团队空间与多窗体管理
- 支持创建多个项目级团队窗体（如「AI 软件开发团队」），通过桌面原生文件夹选择器绑定本机 Git 仓库与默认分支；支持单窗口多标签切换，或将不同团队拆分为独立桌面窗体并行监控。
- 每个团队窗体固定为 **1 位人类 + N 位异构 Agent**，支持动态增删 Agent 成员，头部实时显示成员配比（如 `1 位人类 · 4 位 Agent`）。
- 每个团队必须配置一个**协调模式与默认协调者（Coordinator / Chief）**（详见 4.1.3），以解决模糊指令的入口归属与最终交付收敛。
- 提供预设角色模板（Chief/负责人、产品经理、架构师、研发工程师、测试工程师、Code Reviewer）以降低冷启动配置门槛，同时支持自定义角色。
- 支持从任意 Agent 快捷操作「在 VS Code / Cursor 中打开该 Worktree」「在终端中打开」「在 Finder/资源管理器中定位」。

#### 4.1.2 群聊消息流与交互
- **统一消息时间线**：人类消息与各 Agent 消息按时间顺序展示；每条 Agent 消息明确标注 **角色图标（含区分色标）+ 角色名称 + 底层引擎标识**（如 `产品经理 · Claude Code`、`研发工程师 · Codex`），协调者可附带轻量 `Lead` / `Chief` 徽标。
- **`@Mention` 路由与高亮**：
  - 人类和 Agent 均可在消息中使用 `@角色名`（如 `@架构师`、`@研发工程师`）。
  - 系统遵循「**直连优先，Chief 兜底**」混合路由规则（详见 4.1.3），避免无意义的传话筒中转。
- **流式展示与过程折叠**：Agent 执行过程中实时流式推送输出；底层的 Shell 命令、文件读写与工具调用默认折叠为可展开的“执行步骤卡片”，保持群聊主线清爽可读。
- **结构化交付物卡片**：代码变更自动附带分支名、变更文件数与 Diff/PR 入口；缺陷反馈自动附带关联任务单 ID 与状态。
- **人工随时干预**：人类可随时发送补充指令、点击“暂停当前 Agent”、接管任务或在群聊内直接完成高危操作审批。

#### 4.1.3 团队协调机制：Chief / Coordinator 槽位与混合路由

为避免“全群抢答 / 无人响应”与“事事经过 Chief 变成传话筒”两种极端，每个团队（窗体）强制具备**协调入口配置**，但不强制额外增加独立行政 Agent，也不强制所有消息绕行中转。

**1. 三种协调配置形态（两种主流 + 高级手动模式，支持随时切换）**

| 协调模式 | 适用规模 | 工作方式 | 典型示例 |
| :--- | :--- | :--- | :--- |
| **角色兼任（`role_lead`，轻量默认）** | 2–4 位 Agent | 不额外新增第 N+1 位 Agent，由某核心业务角色兼任默认协调者（带 `Lead` 标识） | 原型图中的「产品经理（Claude Code）」兼任入口与拆解 |
| **独立 Chief（`dedicated_chief`）** | 5+ Agent 或多线并行团队 | 单独配置专职 `Chief / 负责人`（推荐 Claude Code），**不直接写业务代码**，专注拆解、并行调度、质量验收与最终汇报 | 大型研发/交付窗体（Chief + PM + 架构 + 前后端研发 + QA） |
| **纯手动路由（`manual_only`，高级选项）** | 极简专家工作台 | 不设自动入口，必须通过显式 `@角色` 唤醒对应 Agent | 2 人工具窗体（如 `研发 Codex + 审查 Claude`） |

**2. 混合路由三原则（直连优先，异常升级）**

```mermaid
flowchart LR
    H["人类发言"] -->|未 @ 任何人| C["唤醒 Chief / Lead：拆解需求并派单"]
    H -->|显式 @某 Agent| A["直达目标 Agent：跳过 Chief 不中转"]
    A -->|标准上下游交接| B["直连下游 Agent：如 研发 与 测试"]
    B -->|完成汇总 / 冲突 / 熔断 / 求助| C
    C -->|阶段汇报 / 决策请求| H
```

- **原则一（模糊入口走 Chief/Lead）**：人类发言未显式 `@` 任何成员时，默认唤醒团队 Coordinator 负责理解意图、拆解任务并分派。
- **原则二（显式 `@` 直达）**：人类明确 `@研发工程师` 时，直接唤醒研发执行，跳过 Chief，降低延迟、节省 Token 并防止上下文转述失真。
- **原则三（同级交接直连，异常/终态才升级）**：专业 Agent 间允许按工作流直接 `@` 或 `assign_task`（例如测试直接打回研发修复）；仅在 **任务整体完成待汇总、跨分支冲突、触发防循环熔断、或子 Agent 主动调用 `escalate_to_coordinator`** 时，才唤醒 Chief 介入仲裁或向人类汇报。

**3. 职责边界：Agent Manager（代码）vs Chief 智能体（LLM）**

| 维度 | Agent Manager（确定性代码控制面） | Chief / Coordinator（LLM 语义协调面） |
| :--- | :--- | :--- |
| **核心职责** | 100% 确定性的路由、状态与安全治理 | 开放式语义理解、任务规划与综合判断 |
| **具体工作** | `@mention` 解析、候命/唤醒状态机、消息队列排队、Git Worktree 分配、跳数/打回次数熔断、Token 预算拦截、审批挂起 | 拆解模糊需求、规划并行依赖、评估各 Agent 产物是否达标、仲裁角色分歧、向人类输出简洁总结 |
| **设计铁律** | 不把确定性调度交给 Prompt 靠概率维持 | 不让 Chief 充当每一步交接的复读机/传话筒 |

---

### 4.2 Agent 身份、配置与生命周期管理

#### 4.2.1 Agent 核心模型
基于方案 C 的基础抽象扩展为可落地的产品配置项：

```ts
export type AgentRuntime = "codex" | "claude";

export type AgentStatus =
  | "idle"      // 候命（绿色）：无推理消耗，等待唤醒
  | "running"   // 执行中（蓝色）：正在推理或执行工具
  | "waiting"   // 等待中（橙色）：等待修复 / 等待审批 / 等待前置任务
  | "paused"    // 已暂停（灰色）：人工暂停或配额耗尽挂起
  | "error";    // 异常（红色）：执行失败或触发熔断

export type WaitingReason =
  | "waiting_for_fix"       // 等待修复（如测试等待研发修复 Bug）
  | "waiting_for_approval"  // 等待人类审批
  | "waiting_for_dependency";// 等待其他 Agent 子任务完成

export interface Agent {
  id: string;
  teamId: string;
  name: string;               // 展示名称，如 "研发工程师"
  role: string;               // 角色标识，如 "chief" | "pm" | "architect" | "developer" | "qa"
  isCoordinator: boolean;     // 是否为当前团队默认协调者（独立 Chief 或兼任 Lead）
  avatarIcon: string;         // 角色图标与主题色
  systemPrompt: string;       // 角色职责、交接规范与协作边界
  runtime: AgentRuntime;      // "codex" | "claude"
  providerId?: string | null; // 供应商绑定：null/"cc-switch:active"（跟随 CC Switch 当前）|"cc-switch:<id>"（按角色独立绑定）|"nexo:manual"（手动 Key）
  model?: string;             // 具体模型版本覆盖（可选）
  sessionId: string | null;   // 底层引擎原生持久化会话 ID
  status: AgentStatus;
  waitingReason?: WaitingReason;
  workspace: {
    worktreePath: string;     // 独立 Git Worktree 路径
    branch: string;           // 专属工作分支
    accessMode: "read_only" | "read_write";
  };
  allowNativeSubagents: boolean; // 是否允许底层引擎（Claude Code / Codex）派生原生临时 Subagent
  skills: string[];           // 绑定的技能/MCP 工具集
  budget: {
    maxTokensPerTask: number;
    maxTurnsPerTask: number;
    timeoutSeconds: number;
  };
}
```

#### 4.2.2 生命周期与状态流转

```mermaid
stateDiagram-v2
    [*] --> idle: 创建并加入团队（候命）
    idle --> running: 收到 @mention / 分配任务 / 事件唤醒
    running --> idle: 任务完成，保存 Session 并释放算力
    running --> waiting: 派发阻塞子任务（等待修复/依赖）或触发高危审批
    waiting --> running: 子任务完成回调 / 人类批准继续
    waiting --> idle: 依赖取消 / 审批驳回并结束任务
    running --> paused: 人类手动暂停 / 触发预算阈值挂起
    paused --> running: 人类恢复执行
    running --> error: 引擎报错 / 超时 / 触发防循环熔断
    error --> idle: 人工重置或重试清理
```

#### 4.2.3 候命（Standby）与按需唤醒机制
- **零推理成本候命**：处于 `idle` 或 `waiting` 状态时，不维持活跃的 LLM 推理循环，仅持久化元数据、原生 `sessionId`、本地会话文件及工作区状态。
- **确定性唤醒**：当消息总线投递目标为该 Agent 的事件（`@mention`、任务指派、缺陷修复通知、审批放行）时，Agent Manager 从存储恢复 `sessionId`，拼接自上次休眠以来的增量群聊摘要与任务载荷，重新唤起对应 SDK 会话。
- **并发队列控制**：单个 Agent 同一时刻仅执行一个活跃任务；执行期间收到的新消息进入该 Agent 的待处理队列，当前轮次结束后按顺序消费（支持人类发送“高优先级打断”指令）。

---

### 4.3 跨引擎通信与任务编排

#### 4.3.1 协作原语（统一注入至 Codex 与 Claude Code）
系统通过内建 MCP Server / SDK Custom Tools 向所有 Agent 暴露一致的协作能力，使 Agent 能够自主感知团队并协作：

| Tool 名称 | 功能说明 | 典型调用场景 |
| :--- | :--- | :--- |
| `list_agents` | 查询团队内所有 Agent 的角色、引擎与能力 | 架构师确认当前团队有哪些执行角色 |
| `get_agent_status` | 查询指定 Agent 当前状态与待办队列 | 派单前检查目标成员是否忙碌或阻塞 |
| `send_message` | 向群聊公开发言（支持 `@mention`） | 播报阶段性结论并交接下一步 |
| `assign_task` | 创建结构化任务单并定向唤醒目标 Agent | 测试工程师发现 Bug 后向研发提交修复任务 |
| `update_task_status` | 更新任务进度、提交产物（Commit/PR/报告）并回调发起方 | 研发修复完成后通知处于 `等待修复` 的测试工程师 |
| `escalate_to_coordinator` | 将阻塞、分歧或终态交付升级给 Chief / Lead（无协调者时直达人类） | 研发与测试对接口语义存在分歧，请求 Chief 裁决或汇总请人类拍板 |
| `read_shared_memory` | 按关键词或语义检索团队共享记忆 | 研发查询架构师定下的 RLS 隔离方案 |
| `write_shared_memory` | 将重要决策、接口契约、踩坑记录写入共享记忆 | 架构师沉淀数据库表结构与租户隔离规范 |

#### 4.3.2 本地异步事件队列与双向闭环
- 采用基于 **SQLite WAL 模式的本地持久化事件队列** 驱动 Agent 调度，零外部中间件依赖，同时具备应用重启后未完成任务自动恢复、按 Agent 顺序排队与失败重试能力。
- **任务流转与群聊同步**：调用 `assign_task` 时，系统自动完成三件事：
  1. 在本地 SQLite 持久化结构化任务单（含发起方、承接方、验收条件、关联分支、父任务 ID）；
  2. 在群聊时间线中生成可点击的任务交接消息；
  3. 若发起方声明需阻塞等待（如测试等待修复），自动将发起方状态置为 `waiting（等待修复）`，同时向承接方投递唤醒事件。

---

### 4.4 跨引擎上下文与共享记忆

Codex 与 Claude Code 的底层会话格式互不兼容，产品采用 **“三层记忆架构”** 彻底解决跨引擎上下文断层：

1. **第一层：引擎私有会话（Private Native Session）**
   - 每个 Agent 独立保存自己的 `sessionId`（Claude Code Session / Codex Thread）。
   - 保证同一 Agent 在多轮唤醒后仍延续自己的完整推理轨迹与局部代码理解。
2. **第二层：群聊与任务账本（Shared Episodic Context）**
   - 本地 SQLite 全量记录群聊消息、任务单详情与交付产物。
   - 每次唤醒异构 Agent 时，Agent Manager 自动提取“该 Agent 上次休眠至今的增量群消息 + 当前指派任务详情”作为本次唤醒输入，避免全量塞入导致上下文爆炸。
3. **第三层：项目级共享语义记忆（Shared Semantic Memory）**
   - 基于本地 **SQLite + `sqlite-vec`（向量检索）+ `FTS5`（关键词全文检索）**，存储结构化知识条目（如 `architecture_decision`、`api_contract`、`bug_postmortem`、`coding_standard`）。
   - Agent 通过 `write_shared_memory` 写入或更新未锁定条目时默认立即生效（标记为「AI 生成 · 待复核」），保障跨引擎自动协作不中断；用户可在团队「记忆」页或群聊提示中核对来源，随时新建、编辑纠正、标记准确、置顶、锁定、停用或回滚历史版本。人类创建或编辑后自动加锁，AI 不可静默覆盖已锁定条目（需走 Diff 待确认）。跨引擎检索及唤醒上下文只使用当前生效版本。详见[共享记忆管理规划](./agent-memory-management.md)。

---

### 4.5 工作空间隔离与代码协作

为解决多 Agent 并发修改同一代码库导致的文件冲突与脏工作区问题：
- **Git Worktree 隔离**：
  - 拥有代码写权限的 Agent（如研发工程师、测试工程师）在分配任务时，由平台自动基于主干或上游交付分支创建独立 Git Worktree 与隔离分支（如 `nexo/dev/task-101`）。
  - 只读角色（如产品经理、架构师）默认挂载只读代码视图或共享基线目录，禁止修改业务代码。
- **跨角色代码交接机制**：
  - 研发完成开发后提交 Commit 到专属分支，并在任务结果中附带 `branch` 与 `commitSha`。
  - 测试工程师被唤醒时，其 Worktree 自动 checkout/同步至目标分支进行测试，避免互相覆盖未提交文件。
- **交付与合并策略**：
  - 默认禁止 Agent 直接 push 到 `main`/`master` 主分支；需通过自动生成的 Diff / Patch 或 Pull Request 经测试通过及人类确认后合入。
- **执行隔离（渐进式）**：
  - MVP 阶段默认依托独立 Git Worktree + Runtime 原生沙箱与工具白名单实现零配置隔离；P1 阶段提供可选 Docker 容器沙箱，供需要强隔离运行未知依赖/测试脚本的项目开启。

---

### 4.6 安全风控、人工审批与成本治理

#### 4.6.1 防无限循环熔断机制（Anti-Loop Guardrails）
针对 Claude 与 Codex 可能反复互相派单、拉锯修改（如测试与研发无限打回）的风险，系统在任务链（Task Chain）维度强制实施四道闸门：
- **最大调用深度（Max Hops）**：同一用户根请求衍生的 Agent 间委派链默认不超过 `10` 跳（可配置）。
- **单任务最大往返次数（Max Ping-Pong）**：同一缺陷/任务在两个 Agent 间来回打回超过 `3` 次时自动熔断；若团队配置了 Chief/Lead，优先由其汇总分歧与可行选项后升级请人类裁决。
- **Token 与费用预算（Budget Cap）**：支持团队级日预算与单任务 Token 上限，达到 80% 预警，达到 100% 暂停并等待人类确认扩容。
- **单次执行超时（Execution Timeout）**：单轮执行超过阈值（如默认 10 分钟）自动终止并上报异常。

#### 4.6.2 人类在环审批（Human-in-the-Loop）
以下高危动作触发时，Runtime 暂停并将对应 Agent 状态切换为 `waiting（等待审批）`，同时在群聊内弹出审批卡片，并在应用退居后台时发送**桌面原生系统通知**与托盘角标提醒：
- 执行破坏性 Shell 命令（如删除目录、重置数据库、生产环境操作）
- 向主分支合并代码或推送远程仓库
- 修改权限配置、访问外部敏感 API
- 触发熔断或预算上限后申请继续执行

#### 4.6.3 权限分级与成本观测
- **最小权限原则与双层多 Agent 边界**：
  - 按角色配置工具白名单与文件目录读写范围（如测试工程师仅允许编辑 `tests/` 目录，研发工程师不可修改 CI/CD 安全配置）。
  - 区分「外层 Nexo 群聊 Agent（持久角色、跨引擎、群聊透明）」与「内层引擎原生 Subagent（单次任务内的临时并行助手）」，每个 Agent 提供独立的 `allowNativeSubagents` 开关：协调角色（Chief/PM）默认关闭以防绕过群聊分工，架构/研发/测试角色默认开启（只读架构师仅开放只读研究型 Subagent），内层 Subagent 调用统一折叠展示于执行步骤卡片并计入任务预算。
- **模型供应商与 CC Switch 只读集成**：支持以严格只读方式自动发现本机 `~/.cc-switch/cc-switch.db` 中已配置的 Claude Code 与 Codex 供应商（兼容火山 Coding Plan、DeepSeek、Kimi、tokenrouter 及官方端点），支持「跟随 CC Switch 当前激活」或「为不同 Agent 独立指定不同供应商」并发运行而不互抢全局配置；未安装 CC Switch 时自动回退至 Nexo 本地钥匙串手填 API Key。
- **成本透明化**：记录每次唤醒的 Runtime 类型、输入/输出 Token、估算费用与耗时，并在工作台提供按任务与按 Agent 维度的汇总统计。

---

### 4.7 通知中心与远程 Webhook 推送（Notifications）

支持本地与远程双通道通知，满足“在电脑前即时响应”与“离开电脑远程盯盘（如长任务、过夜任务）”两类场景：

#### 4.7.1 支持触发的通知事件（可逐项开关）
| 事件类型 | 默认级别 | 触发场景 |
| :--- | :--- | :--- |
| `approval_required` | 高优（默认开） | Agent 触发高危操作挂起，等待人类批准/驳回 |
| `guardrail_triggered` | 高优（默认开） | 触发最大跳数/打回熔断，或预算达到 80%/100% |
| `agent_escalated` | 高优（默认开） | 子 Agent 或 Chief 遇到分歧/阻塞升级请人类拍板 |
| `task_completed` | 普通（默认开） | 根任务或终态交付完成，可验收 Diff/PR |
| `agent_error` | 普通（默认开） | 引擎执行异常或超时终止 |

#### 4.7.2 双通道通知策略
1. **本地通知（默认开启：Electron 原生系统通知）**
   - 直接调用 macOS / Windows 系统原生通知中心，并更新托盘/Dock 未读角标。
   - **防打扰开关**：默认勾选「仅当应用窗口未聚焦或最小化时弹窗」，避免正在看群聊时重复打扰。
   - **快捷直达**：点击通知自动拉起并聚焦对应团队窗体，滚动定位至目标消息或审批卡片。
2. **远程通知（可选配置：可插拔 Webhook）**
   - 用户可在「设置 → 通知与远程推送」添加一个或多个 Webhook 通道，内置两种开箱即用预设：
     - **ntfy 预设**：填写 Topic URL（支持官方 `ntfy.sh` 或自建实例）与可选 Bearer Token，自动映射标题、优先级与图标标签，零门槛推送至手机/手表端。
     - **通用 JSON Webhook**：支持自定义目标 URL、HTTP 方法、自定义 Headers（鉴权 Token 经系统钥匙串加密存储）与标准 JSON 载荷，可无缝对接 Bark、飞书/钉钉/Slack 机器人、Pushover 或自建中转服务。
   - **离开电脑智能触发**：支持配置「仅系统闲置超过 N 分钟（如 3 分钟）才触发远程推送」或「始终同步推送」，避免在电脑前被桌面和手机双重提醒。
   - **隐私脱敏与联调**：默认开启「摘要脱敏模式」（仅推送团队名、Agent 角色与事件摘要，不外泄代码片段和敏感命令原文）；提供「发送测试通知」一键验证按钮与最近推送状态记录。

---

## 5. 界面与交互设计规范（UI/UX）

### 5.1 整体布局与设计体系（shadcn/ui 深色工作台）
界面统一采用 **shadcn/ui（Radix UI + Tailwind CSS + Lucide Icons）** 构建，默认深色主题（对齐原型图的高对比中性炭黑底色 + 细腻 1px 描边 + 语义状态色）：

1. **原生窗体与系统集成**：
   - 支持无边框深色沉浸式标题栏（macOS 红绿灯融合 / Windows 原生控制），顶部支持多团队标签切换或拖出独立窗体；
   - 基于 shadcn `Command` 组件提供全局命令面板（`Cmd/Ctrl + K` 快速跳转团队/Agent/任务），支持 `Cmd/Ctrl + .` 紧急暂停当前运行；
   - 关闭主窗口时可最小化到系统托盘/菜单栏后台候命，任务完成、触发审批或异常熔断时推送系统原生通知，点击直达对应群聊卡片。
2. **三栏可拖拽布局（`ResizablePanelGroup`）**：
   - **左侧导航栏（可折叠）**：团队列表（含运行中/待审批 `Badge`）、当前项目任务板、共享记忆库入口、费用统计与本地偏好设置（API Key 存于系统钥匙串、原生通知与远程 Webhook/ntfy 配置）。
   - **中央主区域（核心交互区，完全对齐原型图风格）**：
     - **顶部 Header**：团队图标 + 团队名称（如 `AI 软件开发团队`）+ 副标题成员统计（如 `1 位人类 · 4 位 Agent`）+ 快捷操作（全局暂停、添加 Agent、打开仓库/IDE）。
     - **中部消息时间线（`ScrollArea`）**：深色高对比卡片流，清晰区分人类气泡与各角色 Agent 气泡；每条消息展示角色图标、名称、引擎标签（`Claude Code` / `Codex`）、正文内容（高亮 `@提及`），底层执行步骤采用 `Collapsible` 默认折叠，交付物与审批采用结构化 `Card`。
     - **底部常驻 Agent 状态栏**：紧贴输入框上方，固定列出当前团队全部 Agent，实时呈现 **状态圆点 + 角色名（协调者展示轻量 `Chief`/`Lead` `Badge`）+ 引擎标签 + 右对齐状态文案**；点击任意 Agent 可在右侧抽屉查看其实时日志、Session 信息与独立 Worktree 状态，并支持在团队设置中一键切换默认协调者。
     - **底部输入框**：支持自然语言输入、输入 `@` 唤起 `Popover`/`Command` 成员联想列表、拖拽本机文件/截图/报错日志直接引用路径。
   - **右侧上下文抽屉（`Tabs` 按需展开）**：
     - **执行流（Live Stream）**：查看选中 Agent 的实时终端输出与工具调用记录。
     - **任务与 Diff**：查看结构化任务单树与对应 Worktree 的代码变更对比，支持一键在本地 IDE 中打开修改文件。
     - **审批队列**：集中处理待确认的高危操作请求。

### 5.2 状态视觉编码规范（对齐原型图）

| 状态标识 | 指示灯颜色 | 右侧文案示例 | 触发含义 |
| :--- | :--- | :--- | :--- |
| `idle` | 🟢 绿色 | `候命` | 空闲待命，零推理消耗，随时可唤醒 |
| `running` | 🔵 蓝色（微弱呼吸动效） | `执行中` | 正在调用 Codex / Claude Code 处理任务 |
| `waiting` | 🟠 橙色 | `等待修复` / `等待审批` / `等待依赖` | 任务阻塞挂起，等待上游回传或人类确认 |
| `paused` | ⚪ 灰色 | `已暂停` | 人类手动暂停或触达预算上限 |
| `error` | 🔴 红色 | `异常` / `已熔断` | 执行报错、超时或触发防循环保护 |

---

## 6. 核心数据模型与技术选型

### 6.1 核心业务实体关系（ER 概览）

```mermaid
erDiagram
    TEAM ||--o{ AGENT : contains
    TEAM ||--o{ MESSAGE : has
    TEAM ||--o{ TASK : tracks
    TEAM ||--o{ MEMORY_ENTRY : shares
    AGENT ||--o{ TASK : assigned_to
    AGENT ||--o{ EXECUTION_RUN : executes
    TASK ||--o{ APPROVAL_REQUEST : requires
    TASK ||--o{ TASK : parent_of
```

- **Team**：`id, name, repoPath, defaultBranch, coordinatorMode(role_lead|dedicated_chief|manual_only), coordinatorAgentId?, budgetPolicy, createdAt`
- **Agent**：`id, teamId, name, role, isCoordinator, runtime, model, sessionId, status, waitingReason, worktreePath, branch, permissions, skills`
- **Message**：`id, teamId, senderType(human|agent|system), senderId, content, mentions[], taskId?, metadata, createdAt`
- **Task**：`id, teamId, parentTaskId?, rootRequestId, creatorAgentId, assigneeAgentId, title, description, status, hopCount, pingPongCount, artifactRef, createdAt, updatedAt`
- **ExecutionRun**：`id, agentId, taskId, runtime, inputTokens, outputTokens, costUsd, durationMs, status, errorSummary`
- **MemoryEntry**：`id, teamId, category, title, content, embedding(vector), authorId, version, updatedAt`
- **ApprovalRequest**：`id, teamId, agentId, taskId, actionType, payload, status(pending|approved|rejected), decisionNote?, decidedAt`
- **NotificationChannel**：`id, name, type(native|ntfy|webhook), enabled, events[], config(url/headers/priority/onlyWhenIdleSeconds/redactBody), createdAt`

### 6.2 推荐技术栈（方案 C · 桌面端本地优先版）
| 模块 | 技术选型 | 说明 |
| :--- | :--- | :--- |
| **开发语言** | TypeScript | 桌面主进程、渲染层与两大官方 SDK 生态完全统一 |
| **桌面应用框架** | Electron（Main + UtilityProcess + Renderer） | 内置 Node.js 直接运行 Codex/Claude SDK，免外部 Sidecar 打包复杂性 |
| **前端界面与组件库** | React + Vite + Tailwind CSS + **shadcn/ui** | Radix UI 无障碍原语 + Lucide Icons，默认深色主题高度契合原型图风格 |
| **进程间通信** | Typed Electron IPC + MessagePort | 替代网络 HTTP/WS，低延迟推送流式输出与状态栏变更 |
| **Codex Runtime** | `@openai/codex-sdk` / App Server | 支持任务启动、恢复、流式事件与审批回调 |
| **Claude Runtime** | `@anthropic-ai/claude-agent-sdk` | 支持进程内运行 Agent 与自定义工具注入 |
| **通信协议** | 本地事件调度 + 内建 MCP（远期兼容 A2A） | MCP 解决工具调用，本地队列解决 Agent 间异步协作 |
| **消息队列** | SQLite WAL 持久化事件队列 + 内存调度器 | 零中间件依赖，支持按 Agent 顺序排队与崩溃恢复 |
| **持久化存储** | SQLite（`better-sqlite3` + Drizzle ORM） | 单文件本地数据库（`~/.nexo/nexo.db`），零运维 |
| **长期共享记忆** | SQLite + `sqlite-vec` + `FTS5` | 混合向量语义召回与关键词检索 |
| **代码隔离** | 本机 Git Worktree | 每 Agent 独立工作目录与分支，杜绝并发写冲突 |
| **凭证安全** | Electron `safeStorage`（OS Keychain / DPAPI） | API Key 系统级加密存储，绝不明文落盘 |
| **运行沙箱** | Runtime 原生沙箱（MVP） / 可选 Docker（P1） | 默认开箱即用，进阶支持容器强隔离 |

> **演进说明**：存储层与队列层均通过接口抽象封装，若未来推出云端/服务端版本，可平滑替换底层实现为 PostgreSQL (`pgvector`) + Redis Streams。

---

## 7. 迭代路线图与验收标准

### 7.1 阶段一：MVP 核心闭环（预计 14 天，单人全栈基准）

| 周期 | 里程碑 | 核心交付内容 | 验收标准（DoD） |
| :--- | :--- | :--- | :--- |
| **第 1–2 天** | **双引擎接入** | 封装 Codex SDK 与 Claude Agent SDK 的统一 Adapter 接口 | 通过同一调用接口分别驱动 Claude Code 与 Codex 完成任务并输出归一化事件流 |
| **第 3–4 天** | **持久化 Agent** | 实现 Agent 数据模型、独立身份配置、Session 保存与恢复、候命/唤醒状态机 | Agent 执行后释放进程回归 `候命`；再次唤醒能准确记住上一轮上下文，且空闲时零模型调用 |
| **第 5–6 天** | **Agent 通信与编排** | 实现 SQLite 持久化事件队列；注入内建协作 MCP Tools（发消息、派任务、升级协调者、回传结果）与混合路由引擎 | 支持无 `@` 走 Chief/Lead、显式 `@` 直达目标 Agent、同级任务直连回调与异常升级 Chief |
| **第 7–9 天** | **桌面端群聊 UI** | 搭建 Electron + React 深色桌面工作台：群聊流式输出、引擎与协调者标签、`@Agent` 路由、底部实时状态栏与系统通知 | 完整跑通「1 位人类 + 4 位 Agent（PM/架构/研发/测试）」及「独立 Chief 模式」桌面端闭环，状态栏实时切换 `候命`/`执行中`/`等待修复` |
| **第 10–14 天** | **隔离、记忆、风控与通知** | 接入 Git Worktree 隔离、`sqlite-vec` 共享记忆、防循环熔断、预算限制、高危审批、Electron 原生通知与远程 Webhook（ntfy）推送及桌面打包 | 两名代码 Agent 并发编辑本机仓库无冲突；构造打回熔断或高危审批可稳定触发桌面通知及 ntfy 远程推送；产出可安装的本地桌面包 |

### 7.2 阶段二：工程化与交付体验增强（P1）
- Docker 执行沙箱与细粒度目录/命令权限策略。
- 右侧 Diff 预览、一键创建 GitHub/GitLab PR 与自动运行 CI 检查结果回传群聊。
- 完整的 Token/费用账单看板与按角色模型路由配置。
- 多团队窗体并行管理与一键归档/恢复冷备工作区。

### 7.3 阶段三：平台化与生态扩展（P2）
- 接入 A2A（Agent-to-Agent）标准协议，支持外部第三方 Agent 加入群聊。
- 支持更多异构 Runtime（如 Gemini CLI / 自定义本地 Agent）。
- 团队模板市场与可复用的 SOP 工作流包（如研发团队、安全审计团队、数据分析团队）。

---

## 8. 关键风险与上线前验证清单

1. **SDK 版本与能力兼容性风险**
   - `@openai/codex-sdk`（含 App Server 模式）与 `@anthropic-ai/claude-agent-sdk` 处于快速迭代期，需在第 1–2 天即完成 Session Resume、流式事件、Tool Injection 与中断取消能力的最小原型（PoC）实测。
2. **认证方式与服务条款（ToS）合规风险**
   - 商业化前必须明确区分个人订阅登录态与官方 API Key 计费模式，严格核查 OpenAI 与 Anthropic 关于 SDK 自动化编排与多用户托管场景的服务使用条款。
3. **跨引擎行为一致性风险**
   - 不同模型对 `@mention` 格式和自定义协作工具的遵循度存在差异，需在 System Prompt 与 Tool Schema 中设置强约束，并在网关层做容错解析与兜底提醒。
4. **长会话上下文膨胀与成本失控风险**
   - 长期存在的 Agent 随着历史会话增长，单次唤醒的输入 Token 会持续上升；需设计会话滚动压缩（Compaction）或按任务周期重建原生 Session、仅保留共享记忆的机制。
5. **本地磁盘与多 Worktree 空间管理**
   - 候命态虽无 LLM 推理与云端服务器费用，但多个项目的独立 Git Worktree（尤其含 `node_modules` 等依赖目录）与会话日志会占用可观本机磁盘空间，需提供闲置 Worktree 一键清理与工作区归档能力。
