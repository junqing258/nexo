# Nexo Agent 共享记忆管理与人类干预规划文档

> **文档状态**：规划草案 v1.1  
> **更新日期**：2026-12-10  
> **关联文档**：[PRD.md](./PRD.md)（4.4 节）、[TDD.md](./TDD.md)（5、6、7 节）  
> **核心目标**：保持「**AI 写入默认即时生效**」的现有自动化协作体验，同时补齐「**可溯源、可复核、可编辑纠正、可锁定防覆盖、可停用与一键回滚**」的完整人类干预闭环，解决 AI 记忆不准确导致的跨引擎误差扩散问题。

---

## 1. 背景、痛点与设计原则

### 1.1 为什么必须对 Agent 记忆进行治理
Nexo 采用「1 位人类 × N 位异构 Agent（Claude Code / Codex）」协作架构，**项目级共享语义记忆（Shared Semantic Memory）** 是跨越不同引擎会话断层的核心桥梁。如果只有自动写入、缺少人类事后干预与保护机制，会引发五类典型问题：

1. **错误记忆难以发现与修正**：AI 基于局部上下文或阶段性误判写入了不准确的架构决策/接口契约，当前 UI 只有“硬删除”，无法就地编辑微调，也无法标记“人类已核验”。
2. **人类共识易被 AI 静默覆盖**：当前实现按 `(team_id, title)` 匹配同名直接 `UPDATE` 覆盖，人类好不容易纠正过或确认过的规范，可能被后续 Agent 再次覆写回错误内容。
3. **无版本快照，改坏无法回退**：每次覆盖直接改写 `content`、丢弃旧版正文，发现新版本写偏后无法查看 Diff，更无法一键回滚到上一版。
4. **来源与引用不透明**：群聊中发现 Agent “莫名坚持某个错误前提”时，无法快速知道是哪条记忆在起作用，也无法追溯它由哪个 Agent 在哪次任务/运行中写入。
5. **过时记忆持续污染上下文**：需求变更或重构后，陈旧记忆仍持续参与 `ContextBuilder` 召回；删掉怕丢记录，不删又反复误导模型，缺少「软停用」机制。

### 1.2 现状差距盘点（基于当前 Nexo 代码库）

| 维度 | 当前实现现状 | 核心缺口 |
| :--- | :--- | :--- |
| **数据层**（`packages/storage-sqlite`） | 单表 `memory_entries` + `memory_entries_fts`，同名写入直接覆盖 `content` 并递增 `version` | 无历史版本表、无 `ai_unverified` / `human_verified` 标识、无停用态、无人类锁定/置顶字段、无来源与召回溯源 |
| **写入链路**（`mcp-nexo` / `agent-manager.ts`） | `write_shared_memory` 直接落库生效 | 同名写入无视人类是否已修改过；无法指定 `memoryId` 精准更新；未记录变更理由与版本快照 |
| **召回链路**（`ContextBuilder` / `read_shared_memory`） | 直接查询 `memory_entries` 全部行并注入 Prompt | 无生效/停用状态过滤、无召回溯源记录、人类纠正记忆后未向受影响 Agent 同步勘误通知 |
| **IPC 与事件**（`packages/shared/src/ipc.ts`） | 仅 `memory.list` 与 `memory.delete`；无专属流式事件 | 缺少创建、编辑、核验、锁定、置顶、停用、版本历史、回滚、冲突处理接口与实时推送 |
| **交互入口**（`InspectorDrawer.tsx`） | 右侧抽屉「记忆」Tab 仅展示扁平列表 + 垃圾桶删除按钮 | 无新建/编辑表单、无 `AI 待复核` 筛选、无版本 Diff 与回滚、无群聊内联纠偏入口 |

### 1.3 五项核心设计原则

1. **默认即时生效，不打断自动协作（Active-by-Default）**：**保持现有逻辑**，AI 调用 `write_shared_memory` 新增或更新**未锁定**条目时立即生效并更新检索索引，确保 `PM → 架构师 → 研发 → 测试` 以及无人值守长任务的跨引擎记忆共享无缝流转，不要求人类每条必审。
2. **显式可信度标记，一眼区分 AI 与人类（Visible Provenance）**：AI 自动写入生效的条目默认标记为 `ai_unverified`（UI 标注 `AI 生成 · 待复核`），人类创建/编辑/点选核验的条目明确标记为 `human_authored` / `human_verified`，方便人类随时快速扫一眼并纠偏。
3. **人类修改自动加锁，严防 AI 回写覆盖（Human-Authoritative Lock）**：人类主动新建、编辑纠正、回滚或手动锁定的条目默认开启保护锁（`locked = true`）。**AI 绝不可静默覆盖已锁定条目**——若 AI 试图修改已锁定条目，系统保留当前人类版本不变，自动将其转为一条「修订建议（`pending`）」并展示 Diff，交由人类决定是否采纳。
4. **全版本留痕，随时可改、可停、可回滚（Editable, Disableable & Reversible）**：每一次 AI 写入、人类编辑与回滚都写入不可变版本快照（`memory_revisions`）。人类无需担忧 AI 写错——发现不准时可随时**原地编辑纠正**、**一键回滚旧版**或**软停用**（立即移出检索索引但保留记录）。
5. **严格按生效态隔离检索（Active-Only Retrieval）**：`read_shared_memory`、`ContextBuilder` 自动注入、`/memory` 默认查询以及 FTS5 / 向量检索索引，严格只读 `status = 'active'` 的条目；被停用/归档的记忆以及针对锁定条目的未确认修改建议绝不污染 Prompt。

---

## 2. 三层记忆的治理边界与联动机制

Nexo 的「三层记忆架构」各自承担不同职责，人类干预方式需清晰分层：

| 记忆层级 | 存储载体 | 准确性风险 | 人类干预方式 |
| :--- | :--- | :--- | :--- |
| **L1：Agent 私有原生 Session** | Claude Session / Codex Thread（本地引擎会话文件） | 长对话累积偏见、旧认知残留 | 通过「重置会话（`/reset`）」清空；上下文达阈值压缩时提炼为 L3 记忆（标注 `session_compaction` + `ai_unverified` 便于复核） |
| **L2：群聊与任务账本** | SQLite `messages` / `tasks` / `execution_runs` | 记录客观交互过程，不可篡改 | 作为 **L3 记忆的溯源证据**，支持从记忆一键跳转回原始发言、任务单与执行日志 |
| **L3：项目级共享语义记忆（本文重点）** | SQLite `memory_entries` + `memory_revisions` + `FTS5` / `sqlite-vec` | **最高风险**：跨引擎持久化共享，错误会向全员扩散 | **默认生效 + 全生命周期人工干预**：主动新建 / 一键核验 / 随时编辑纠正 / 置顶 / 锁定防覆盖 / 软停用 / 版本 Diff 与一键回滚 |

### 关键联动：记忆勘误回流（Correction Propagation）
当一条已生效记忆曾被某 Agent 召回过，随后被人类**编辑纠正**、**回滚**或**停用**时，该 Agent 的 L1 私有会话中可能仍残留旧版本认知。系统通过两级轻量机制防止“改了记忆但 Agent 仍按旧版干活”：

1. **自动勘误提示（默认开启）**：记录记忆纠正/停用事件。当曾召回过该记忆的 Agent 下次被唤醒时，`ContextBuilder` 在增量上下文顶部注入简短的 `## 共享记忆勘误通知`，明确告知该条目已被人类更新至 `vN` 或已停用，要求废弃旧认知、以当前生效版本为准。
2. **可选会话重置（按需触发）**：人类在编辑或停用一条关键记忆时，保存弹窗提供轻量勾选项「同时重置受影响 Agent 的会话上下文（仅列出曾引用过该记忆且当前空闲的 Agent）」，一键彻底清除 L1 残留。

---

## 3. 核心业务模型与生命周期设计

### 3.1 「主条目 + 版本修订」双层模型
即使采用“默认即时生效”，仍需将共享记忆拆分为两层实体，以同时满足**零破坏回滚**与**人类锁定条目防覆盖**：

- **记忆主条目（`MemoryEntry`）**：代表团队中一条持久化的知识主题，保存**当前生效快照**、生命周期状态（`active` / `disabled` / `archived`）、可信度等级（`human_authored` / `human_verified` / `ai_unverified`）、治理标记（`pinned` / `locked`）以及召回统计。
- **记忆修订历史（`MemoryRevision`）**：记录每一次变更快照与溯源信息（提出者、Run ID、Task ID、Message ID、变更理由）：
  - **常规写入（默认路径）**：AI 新增或修改未锁定条目时，直接更新主表并写入一条 `status = 'applied'` 的版本快照，历史版本完整留存、随时可 Diff 与回滚；
  - **受保护冲突路径**：当 AI 试图修改**人类已锁定（`locked = true`）**的条目（或团队主动切换为严格先审模式）时，写入一条 `status = 'pending'` 的待确认修订建议，主表当前生效版本保持不动，等待人类在 Diff 视图中决策。

### 3.2 写入路由与生命周期状态机

```mermaid
flowchart TD
    W["Agent 调用 write_shared_memory"] --> M{"是否命中已有条目?"}
    M -->|否 · 新建| P1{"团队模式是否为严格先审?"}
    P1 -->|否 · 默认模式| A1["立即生效 (active / ai_unverified)\n记录 revision(applied) + 更新 FTS5"]
    P1 -->|是 · review_required| Q1["进入待确认队列 revision(pending)\n暂不写入主表与索引"]

    M -->|是 · 更新已有条目| L{"目标条目是否已锁定 (locked=true)\n或团队为严格先审?"}
    L -->|否 · 未锁定| A2["立即更新生效 (version+1 / ai_unverified)\n保留旧版快照 + 记录 revision(applied) + 更新 FTS5"]
    L -->|是 · 已锁定/严格模式| Q2["保护当前生效版本不动\n生成冲突修订建议 revision(pending) 待人类看 Diff 裁决"]
```

```mermaid
stateDiagram-v2
    direction LR
    [*] --> active: AI 自动生效 (ai_unverified)\n或 人类主动新建 (human_authored · locked)
    active --> active: 人类点选「标记准确」(human_verified)\n人类编辑纠正 (自动 locked + version+1)\n人类一键回滚到历史版本 (自动 locked)\nAI 更新未锁定条目 (version+1)
    active --> disabled: 人类停用（立即移出检索索引）
    disabled --> active: 人类重新启用（重建检索索引）
    disabled --> archived: 归档冷存
    archived --> active: 从归档恢复
```

### 3.3 团队级记忆策略（`memoryPolicy`）
默认保持现有即时生效体验，同时允许按团队灵活配置（存放在 `teams.memory_policy_json`）：

| 策略模式 | AI 新增记忆 | AI 修改未锁定记忆 | AI 修改人类锁定记忆 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`auto_apply`（默认 · 保持现有逻辑）** | **立即生效**（标记 `ai_unverified`） | **立即生效**（保留旧版快照可回滚） | **拦截为待确认修订（`pending`）** | 绝大多数协作场景：不打断多 Agent 自动流转，同时守住人类修改防覆盖红线 |
| **`review_required`（可选严格模式）** | 进入 `pending` 待审 | 进入 `pending` 待审 | 进入 `pending` 待审 | 高合规/高敏感项目，要求每条记忆入库前均须人工放行 |

> **核心防线**：无论选择哪种模式，只要人类主动创建、编辑纠正、回滚或手动锁定了某条记忆（`locked = true`），AI 永远不能静默改写，必须走 Diff 待确认流程。

---

## 4. 人类修改与干预入口设计（UI/UX）

围绕“**默认自动生效、随时低摩擦纠偏**”的交互心智，在现有桌面三栏工作台内设计四个互补入口：

### 4.1 入口一：右侧详情抽屉「记忆」Tab（主工作台）
升级现有 `InspectorDrawer` 的「记忆」Tab，让人类能一眼看清哪些是 AI 自动记的、哪些是自己核验过的，并随时修改/停用/回滚：

1. **顶部工具条**：
   - 搜索框（按标题、正文、变更理由即时过滤）；
   - 分类筛选（全部 / 架构决策 / 接口契约 / 故障复盘 / 编码规范 / 通用）；
   - `+ 新建记忆` 主按钮 + `全屏管理` 展开按钮。
2. **三段式状态子标签（Segmented Tabs）**：
   - **`生效中 (M)`（默认首屏）**：展示所有参与跨引擎召回的记忆，置顶项固定排最前；内置快捷过滤芯片：`全部` / `AI 待复核 (X)` / `人类已核验` / `已锁定`。
   - **`待确认修改 (K)`**：承载 AI 试图修改**人类锁定条目**时产生的修订建议（或严格模式下的待审新增）；当 `K > 0` 时在抽屉 Tab 与顶栏 `toolbarControls` 显示角标提醒，当 `K = 0` 时保持安静不打扰。
   - **`已停用`**：集中展示已停用/归档条目与已驳回的修订建议，支持一键「重新启用」。
3. **生效中记忆卡片交互**：
   - **元信息与可信度标识**：
     - 分类标签 + 版本号 `vN`；
     - 可信度徽标：`AI 生成 · 待复核`（浅琥珀色轻提示，提醒人类抽空看一眼） / `人类已核验` / `人类编写`；
     - 状态图标：锁图标（`已锁定，防 AI 覆盖`）、图钉图标（`置顶优先召回`）、召回次数（如 `已引用 5 次`）；
     - 来源溯源快捷入口：标注写入 Agent（如 `架构师 · Claude`），点击可跳转到对应的群聊消息 / 任务 / 执行日志核对上下文。
   - **人类快捷干预动作**：
     - `编辑`：原地/弹窗修改分类、标题、正文并可填修改备注；保存后生成新版本，默认标记 `human_verified` 并开启 `locked = true` 防止 AI 改回错误内容；
     - `标记准确`（仅 `ai_unverified` 显示）：人类看一眼确认没问题后一键点选，转为 `human_verified`（可选同时加锁）；
     - `锁定 / 解锁`：显式控制是否允许 AI 后续自动更新该条目；
     - `置顶 / 取消置顶`：置顶记忆在唤醒召回时享有高优先级；
     - `版本历史`：展开该条目的全部历史修订，支持任意两版行级红绿 Diff 对比，并可一键「回滚到此版本」；
     - `停用`：一键将不准确或过时的记忆移出检索索引（保留历史，随时可恢复）；
     - `彻底删除`：收纳在二级菜单中，需二次确认。
4. **待确认修改卡片交互（锁定冲突 / 严格模式）**：
   - 默认展示 **当前生效版 vs AI 提议版** 的行级红绿 Diff + AI 填写的变更理由 + 来源溯源链接；
   - 提供三键操作：`采纳更新`、`编辑后采纳`、`驳回（保留当前版）`。

### 4.2 入口二：群聊时间线内联干预（零跳转就地纠偏）
让人类在看群聊时就能第一时间感知并纠正 AI 记忆，无需刻意切换抽屉：
1. **AI 写入记忆内联提示条**：
   - 当 Agent 调用 `write_shared_memory` 自动生效时，在消息折叠步骤下方呈现一条紧凑提示条：
     > `已写入共享记忆 · 架构师新增「PostgreSQL RLS 隔离方案」（v1 · AI 生成）` &nbsp; `[编辑纠正]` &nbsp; `[标记准确]` &nbsp; `[停用]`
   - 若 AI 触及了人类已锁定条目，提示条变为琥珀色冲突提示：
     > `锁定保护 · 研发工程师提议修改「API 鉴权规范」（未覆盖当前版）` &nbsp; `[查看 Diff]` &nbsp; `[驳回]`
2. **记忆引用反向溯源**：
   - 当某轮回复在 `ContextBuilder` 或 `read_shared_memory` 中召回了共享记忆时，在步骤区展示轻量标签 `参考了 2 条共享记忆`；展开后点击任意条目直接定位到右侧抽屉编辑或停用——**发现 Agent 被错误记忆带偏时，10 秒内定位根源并修正**。

### 4.3 入口三：全屏记忆管理工作台（`MemoryManagerDialog`，P2）
当团队共享记忆较多或包含长篇 Markdown ADR 时，点击抽屉顶部「全屏管理」打开双栏视图：
- **左栏**：多维筛选（待复核 / 已核验 / 已锁定 / 分类 / 写入 Agent）+ 多选批量操作（批量标记准确、批量停用、批量加锁）。
- **右栏**：宽幅 Markdown 编辑器 + 并排 Diff + 完整版本时间线 + 近期召回记录（哪些 Agent 在哪些 Run 中引用了此记忆）+ Markdown 导出/导入。

### 4.4 入口四：Slash Command 键盘流快捷入口
在现有内置 `/memory` 命令基础上扩展：
- `/memory [关键词]`：检索当前生效记忆（附带 `[vN · AI待复核/已核验 · 已锁定]` 标记）
- `/memory unverified`：快速列出所有尚未人工核验的 AI 记忆，方便逐条过目
- `/memory add <category> <title> :: <content>`：人类直接写入一条生效且自动锁定的记忆
- `/memory open`：展开右侧抽屉并定位到「记忆」Tab

---

## 5. 技术架构与接口设计

### 5.1 本地 SQLite Schema 演进与无损迁移

在 `packages/storage-sqlite/src/schema.ts` 中对 `memory_entries` 增量扩列，并新增 `memory_revisions` 与 `memory_recall_logs`：

```sql
-- 1. 记忆主表（保留现有表名，增量扩展治理字段）
CREATE TABLE IF NOT EXISTS memory_entries (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  category             TEXT NOT NULL CHECK (category IN ('architecture_decision', 'api_contract', 'bug_postmortem', 'coding_standard', 'general')),
  title                TEXT NOT NULL,
  content              TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'archived')),
  trust_level          TEXT NOT NULL DEFAULT 'ai_unverified' CHECK (trust_level IN ('human_authored', 'human_verified', 'ai_unverified')),
  pinned               INTEGER NOT NULL DEFAULT 0,
  locked               INTEGER NOT NULL DEFAULT 0,
  author_type          TEXT NOT NULL DEFAULT 'agent' CHECK (author_type IN ('human', 'agent')),
  author_agent_id      TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  active_revision_id   TEXT NULL,
  version              INTEGER NOT NULL DEFAULT 1,
  last_verified_at     INTEGER NULL,
  hit_count            INTEGER NOT NULL DEFAULT 0,
  last_recalled_at     INTEGER NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

-- 2. 记忆版本快照与冲突待确认表
CREATE TABLE IF NOT EXISTS memory_revisions (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  memory_id            TEXT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  revision_no          INTEGER NULL, -- 生效版本分配连续版本号；pending/rejected 为 NULL
  proposal_kind        TEXT NOT NULL CHECK (proposal_kind IN ('ai_create', 'ai_update', 'session_compaction', 'human_create', 'human_edit', 'rollback')),
  status               TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'pending', 'approved', 'approved_with_edits', 'rejected', 'superseded')),
  base_version         INTEGER NULL, -- 基于哪一版本提出修改，用于冲突提示
  category             TEXT NOT NULL CHECK (category IN ('architecture_decision', 'api_contract', 'bug_postmortem', 'coding_standard', 'general')),
  title                TEXT NOT NULL,
  content              TEXT NOT NULL,
  change_summary       TEXT NULL,
  proposer_type        TEXT NOT NULL CHECK (proposer_type IN ('human', 'agent', 'system')),
  proposer_agent_id    TEXT NULL REFERENCES agents(id) ON DELETE SET NULL,
  source_run_id        TEXT NULL REFERENCES execution_runs(id) ON DELETE SET NULL,
  source_task_id       TEXT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  source_message_id    TEXT NULL REFERENCES messages(id) ON DELETE SET NULL,
  review_note          TEXT NULL,
  reviewed_at          INTEGER NULL,
  created_at           INTEGER NOT NULL
);

-- 3. 记忆召回与勘误追踪表
CREATE TABLE IF NOT EXISTS memory_recall_logs (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id              TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  memory_id            TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
  memory_version       INTEGER NOT NULL,
  agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id               TEXT NOT NULL REFERENCES execution_runs(id) ON DELETE CASCADE,
  channel              TEXT NOT NULL CHECK (channel IN ('context_builder', 'mcp_read')),
  created_at           INTEGER NOT NULL
);

-- 关键索引
CREATE INDEX IF NOT EXISTS idx_memory_entries_team_status ON memory_entries(team_id, status, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_revisions_team_pending ON memory_revisions(team_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_revisions_memory ON memory_revisions(memory_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memory_recall_run ON memory_recall_logs(run_id);
CREATE INDEX IF NOT EXISTS idx_memory_recall_agent_mem ON memory_recall_logs(agent_id, memory_id, created_at DESC);
```

**存量数据库平滑迁移（`runMigrations()`）**：
- 检测 `memory_entries` 缺失列后依次执行 `ALTER TABLE ADD COLUMN`；
- 存量记忆保持 `status = 'active'`、`trust_level = 'ai_unverified'`、`locked = 0`，并为其补齐一条基线 `memory_revisions(revision_no = version, status = 'applied')` 回填 `active_revision_id`，零破坏无缝升级；
- 在 `teams` 表增加 `memory_policy_json` 列，默认值 `{"reviewMode":"auto_apply","lockHumanEdits":true,"injectCorrectionNotice":true}`。

**检索索引强一致性约束**：
- 所有改变主条目内容或 `active` 状态的操作（AI 生效写入、人类新建/编辑/回滚、停用、恢复、删除），均在**同一 SQLite 事务**内同步维护 `memory_entries_fts`（及后续 `memory_entries_vec`）：
  - `status = 'active'`：索引实时与主表生效内容一致；
  - `status IN ('disabled', 'archived')` 或删除：即刻移出 FTS5 索引，确保任何路径都不再召回。

### 5.2 MCP 协作工具契约升级（`packages/mcp-nexo`）

1. **`write_shared_memory`（完全向后兼容）**
   - 输入参数：
     ```ts
     {
       category: MemoryCategory;
       title: string;
       content: string;
       memoryId?: string; // 可选：指定更新已有条目（未传时按同团队同 title 匹配非归档条目）
       reason?: string;   // 可选：记录沉淀或更新依据，便于人类复核与 Diff 阅读
     }
     ```
   - 服务端执行逻辑：
     1. 自动从 `McpRunContext` 捕获 `teamId`, `agentId`, `runId`, `taskId` 作为来源溯源；
     2. 查找目标已有条目（优先 `memoryId`，其次同团队同 `title`）；
     3. **分支 A（默认即时生效）**：当 `memoryPolicy.reviewMode === 'auto_apply'` 且（新建 或 目标未锁定 `locked === 0`）：
        - 在事务中新建或更新 `memory_entries`（`version + 1`、`trust_level = 'ai_unverified'`），同步写入 `memory_revisions(status = 'applied')` 与 `memory_entries_fts`，推送 `memory.changed` 事件；
        - 返回 `{ ok: true, applied: true, status: "applied", entry, revisionId }`。
     4. **分支 B（锁定保护 / 严格审核拦截）**：当目标条目 `locked === 1` 或团队开启 `review_required`：
        - 不修改主表与索引；若同一 Agent 对同一目标已有未审 `pending` 建议，自动 `supersede` 旧建议，写入新的 `memory_revisions(status = 'pending')`，推送 `memory.changed` 事件；
        - 返回 `{ ok: true, applied: false, status: "pending_review", revisionId, targetMemoryId, message: "该记忆已由人类锁定（或团队开启了先审后生效），您的修改已提交为待确认建议，待人类确认后生效。" }`。
2. **`read_shared_memory`（升级）**
   - 严格过滤 `status = 'active'`；
   - 返回结果附带 `id`, `version`, `trustLevel`, `locked`, `pinned`, `updatedAt`，便于模型识别哪些是人类核验的权威结论；
   - 同步写入 `memory_recall_logs` 并递增 `hit_count` / 更新 `last_recalled_at`。

### 5.3 ContextBuilder 召回与勘误注入规则

在 `apps/desktop/src/engine/agent-manager.ts` 的 `buildWakePrompt` 中：
1. **召回排序与配额**：
   - 严格只召回 `status = 'active'`；
   - `pinned = 1` 的条目优先占位（最多 2 条），其余按关键词/语义相关性补齐至 5 条（按 `id` 去重）；
   - 将本次注入条目写入 `memory_recall_logs(channel = 'context_builder')`，并把引用清单存入消息/Run 元数据供群聊展示。
2. **权威度提示格式化**：
   ```markdown
   ## 项目共享记忆（当前生效版本）
   - [architecture_decision · v3 · 人类已核验 · 置顶] 多租户隔离方案: ...
   - [api_contract · v1 · AI生成] 订单接口鉴权规范: ...
   ```
   明确区分 `人类已核验` 与 `AI生成`，引导模型以人类核验版本为最高权威。
3. **勘误通知自动注入**：
   - 检查该 Agent 在历史 `memory_recall_logs` 中曾读取过的 `memory_id`，若其后续被人类编辑更新（`version > recalled_version`）或停用（`status != 'active'`），则在本次唤醒上下文顶部附加简短勘误说明：
     ```markdown
     ## 共享记忆勘误通知（人类已纠正，请废弃旧认知）
     - 「多租户隔离方案」已由人类更新至 v3（备注：租户字段统一使用 org_id），请以最新版本为准。
     - 「旧版缓存降级方案」已被人类停用，请勿继续遵循。
     ```

### 5.4 Typed IPC 与实时事件契约（`packages/shared/src/ipc.ts`）

```ts
memory: {
  list(teamId: string, opts?: { status?: MemoryStatus | "all"; trustLevel?: MemoryTrustLevel | "all"; category?: MemoryCategory | "all"; query?: string }): Promise<MemoryEntry[]>;
  listPendingRevisions(teamId: string): Promise<MemoryRevision[]>;
  getHistory(memoryId: string): Promise<{ entry: MemoryEntry; revisions: MemoryRevision[]; recentRecalls: MemoryRecallSummary[] }>;

  // 人类主动管理与即时纠偏
  create(teamId: string, input: { category: MemoryCategory; title: string; content: string; pinned?: boolean; locked?: boolean; reason?: string }): Promise<MemoryEntry>;
  update(memoryId: string, input: { category?: MemoryCategory; title?: string; content?: string; reason?: string; lockAfterEdit?: boolean; resetAffectedAgentIds?: string[] }): Promise<MemoryEntry>;
  verify(memoryId: string, opts?: { lock?: boolean }): Promise<MemoryEntry>;
  setStatus(memoryId: string, status: "active" | "disabled" | "archived", opts?: { reason?: string; resetAffectedAgentIds?: string[] }): Promise<MemoryEntry>;
  setFlags(memoryId: string, flags: { pinned?: boolean; locked?: boolean }): Promise<MemoryEntry>;
  rollback(memoryId: string, targetRevisionId: string, opts?: { reason?: string; resetAffectedAgentIds?: string[] }): Promise<MemoryEntry>;
  delete(memoryId: string): Promise<void>;

  // 锁定冲突 / 严格模式下的待确认修订处理
  approveRevision(
    revisionId: string,
    edits?: { category?: MemoryCategory; title?: string; content?: string; pinned?: boolean; locked?: boolean; reviewNote?: string }
  ): Promise<{ entry: MemoryEntry; revision: MemoryRevision }>;
  rejectRevision(revisionId: string, reviewNote?: string): Promise<MemoryRevision>;

  // 团队记忆策略切换（默认 auto_apply，可选 review_required）
  updatePolicy(teamId: string, policy: Partial<TeamMemoryPolicy>): Promise<Team>;
}
```

**新增流式事件（`EngineStreamEvent`）**：
```ts
| {
    type: "memory.changed";
    teamId: string;
    unverifiedCount: number;
    pendingConflictCount: number;
    action: "entry_created" | "entry_updated" | "entry_verified" | "entry_status_changed" | "entry_deleted" | "conflict_created" | "conflict_resolved";
    memoryId?: string;
    revisionId?: string;
  }
```
主窗口与所有独立团队窗口订阅 `memory.changed` 后即时刷新列表与角标。

---

## 6. 典型端到端场景（User Journeys）

### 场景 A：自动流转零阻断 + 人类事后发现不准并纠正加锁
1. 架构师（Claude Code）调用 `write_shared_memory` 写入「多租户隔离方案（租户字段 `tenant_id`）」，**立即生效**并正常交接研发，协作流程丝毫不卡顿。
2. 人类在群聊内联提示条或抽屉「记忆」Tab 看到该条带有 `AI 生成 · 待复核` 标识，点开「编辑纠正」将 `tenant_id` 改为 `org_id` 并保存。
3. 条目自动升至 `v2`、变为 `人类已核验` 且自动**加锁（`locked = true`）**；曾读取过 v1 的研发工程师下次唤醒时自动收到勘误通知，不再沿用旧字段。

### 场景 B：AI 试图覆盖人类已纠正的锁定记忆，被 Diff 拦截
1. 后续某轮任务中，研发工程师调用 `write_shared_memory` 试图改写「多租户隔离方案」。
2. 因条目已被人类锁定，系统保持 v2 不动，生成一条 `pending` 冲突修订建议并在顶栏与群聊提示。
3. 人类查看红绿 Diff 后一键「驳回」，人类共识零受污染。

### 场景 C：AI 改坏了未锁定的旧记忆，人类一键回滚
1. 测试工程师更新了一条未锁定的 `coding_standard` 记忆，从 v1 覆盖为 v2。
2. 人类核对后发现 v2 结论片面，打开「版本历史」查看 v1 vs v2 Diff，点击「回滚到 v1」（并自动加锁），瞬间恢复准确记忆且 FTS5 索引同步还原。

### 场景 D：发现 Agent 被过时记忆误导，群聊 10 秒定位停用
1. 人类在群聊看到某条 Agent 回复前提有误，展开其下方的「参考了 2 条共享记忆」，一眼定位到一条旧版 `bug_postmortem`。
2. 点击跳转抽屉一键「停用」（可选重置该 Agent 会话），该记忆即刻移出检索索引。

---

## 7. 分阶段实施路线图与验收标准（DoD）

### Phase 1：默认生效升级 + 人类核心干预入口（P0 · 约 3 天）
| 模块 | 交付内容 | 验收标准（DoD） |
| :--- | :--- | :--- |
| **存储与迁移** | 扩展 `memory_entries`、新建 `memory_revisions`、存量数据平滑迁移、事务化维护 FTS5 索引 | 存量数据库零报错升级；AI 写入默认即时生效并写 `applied` 版本快照；`disabled`/`archived` 条目在检索中 100% 不可见 |
| **锁定防覆盖与事件** | `write_shared_memory` 对已锁定条目（或 `review_required` 模式）拦截为 `pending`；推送 `memory.changed` 事件 | 人类编辑/锁定后的条目，AI 再次同名写入不会覆盖主表，而是生成待确认修订 |
| **IPC 与状态** | 补全 `window.nexo.memory` 增改查核验、锁定、置顶、停用、冲突审批接口；Zustand 实时响应 `memory.changed` | 主窗体与独立团队窗体列表和角标实时同步 |
| **右侧抽屉 UI** | 重构 `InspectorDrawer` 记忆 Tab：生效中（含 `AI 待复核` 筛选）/ 待确认修改 / 已停用三视图，支持新建、编辑纠正、一键标记准确、锁定、置顶、停用、搜索与分类筛选 | 人类可在抽屉内完成全套记忆增改查纠停操作，覆盖单测与 E2E |

### Phase 2：版本 Diff、一键回滚、群聊溯源与勘误回流（P1 · 约 2–3 天）
| 模块 | 交付内容 | 验收标准（DoD） |
| :--- | :--- | :--- |
| **版本历史与 Diff** | 历史修订时间线、任意两版行级红绿 Diff、一键回滚；锁定冲突卡片 Diff 审批 | 任意历史版本可查看对比并无损回滚，FTS5 索引同步刷新 |
| **来源与引用溯源** | 落盘 `memory_recall_logs`；群聊消息内联展示写记忆提示条与「参考了 N 条共享记忆」；支持跳回来源消息/任务/Run 日志 | 群聊中点击内联提示可直接编辑/停用对应记忆 |
| **勘误回流与命令** | `ContextBuilder` 注入人类更新/停用勘误通知；编辑保存时可选重置受影响 Agent 会话；扩展 `/memory unverified` / `add` / `open` | 纠正记忆后再次唤醒曾读取旧版的 Agent，上下文包含明确勘误通知 |

### Phase 3：规模化管理与语义增强（P2 · 按需演进）
- 宽屏双栏 `MemoryManagerDialog`（批量标记准确、批量停用/加锁、Markdown 导入/导出）。
- Session 超限压缩提炼自动落库为 `session_compaction` + `ai_unverified` 条目并保留溯源。
- 接入 `sqlite-vec` 向量召回时复用同一套「生效态同步」事务写入与停用清理逻辑。
- 长期未命中或与近期代码变更可能冲突的陈旧记忆巡检提醒。

---

## 8. 边界情况与风控清单

1. **防止 AI 过度刷屏写入记忆**：
   - 在角色 System Prompt 与 `write_shared_memory` 描述中约束：**仅沉淀跨任务、跨角色的长期共识**，禁止记录临时执行进度；
   - 单次 Execution Run 限制写入频率（如默认最多 `5` 条），且针对已锁定条目的重复修改提议自动 `supersede` 合并，避免冲突列表刷屏。
2. **并发修订冲突提示**：
   - 审核一条基于 `base_version = 2` 的锁定冲突建议时，若人类已将主表更新至 `v3`，界面明确提示基线版本已变化，引导对比 Diff 后使用「编辑后采纳」。
3. **默认低打扰**：
   - 常规 AI 自动生效写入与锁定冲突默认不弹 OS 系统通知和远程 Webhook，仅在应用内角标与群聊提示条轻量呈现。
4. **事务与索引强一致**：
   - 所有写入、编辑、回滚、停用、恢复、删除均封装在 `NexoDatabase` 单事务中，并配套单测确保 `memory_entries`、`memory_revisions` 与 `memory_entries_fts` 严格一致。
