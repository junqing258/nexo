**完全可以。Codex 和 Claude Code 可以同时作为一个多 Agent 系统的执行引擎，甚至可以在同一个群聊中相互通信、分配任务、协同工作、交叉审核。**

不需要修改两者的底层源码，只需要在它们之上构建一个统一的 Agent 调度与通信层。

## **一、整体架构**

每个 Agent 可以选择不同的执行引擎，同时拥有独立的身份、工作目录、历史上下文、工具权限和候命状态。

## **二、三种集成方式**

| 方案     | 实现方式                   | 开发难度 | 推荐场景          |
| -------- | -------------------------- | -------- | ----------------- |
| CLI 集成 | 通过 Shell 相互调用        | 低       | 快速验证          |
| MCP 集成 | 将对方封装成 MCP 工具      | 中       | 主从 Agent 协作   |
| SDK 集成 | 统一管理两种 Agent Runtime | 中高     | 长期多 Agent 平台 |

### **方案 A：通过 CLI 相互调用**

最简单的方式，让 Claude Code 调用 Codex，或者让 Codex 调用 Claude Code。

Claude Code 调用 Codex：

```
codex exec "检查当前项目的代码质量"
```

Codex 调用 Claude Code：

```
claude -p "分析当前项目的架构问题"
```

这种方式几乎不需要额外开发，但不适合复杂的长期协作和状态管理。

### **方案 B：通过 MCP 实现相互调用**

将 Codex 和 Claude Code 分别封装成 MCP Server，向对方暴露 Agent 调用能力。

可以设计以下公共 MCP Tools：

| Tool                  | 功能                  |
| --------------------- | --------------------- |
| `list_agents`         | 查询所有 Agent        |
| `get_agent_status`    | 查看 Agent 状态       |
| `send_message`        | 向其他 Agent 发送消息 |
| `assign_task`         | 分配任务并唤醒 Agent  |
| `get_task_result`     | 获取任务执行结果      |
| `read_shared_memory`  | 读取共享记忆          |
| `write_shared_memory` | 写入共享记忆          |

这样，Claude Code 可以自主决定是否调用 Codex，Codex 也可以主动向 Claude Code 请求协助。

### **方案 C：SDK + 自研 Agent Manager（最推荐）**

分别接入：

- `@openai/codex-sdk`
- `@anthropic-ai/claude-agent-sdk`

OpenAI 官方明确支持通过 SDK 启动、恢复和流式执行 Codex 任务，也可以通过 App Server 管理持久化会话及审批事件。Claude Agent SDK 则支持在自己的进程中运行 Agent 和自定义工具。

OpenAI Developers+1



在上层统一抽象：

```
interface Agent {
  id: string;
  name: string;
  role: string;
  runtime: "codex" | "claude";
  sessionId: string;
  status: "idle" | "running" | "waiting";
  workspace: string;
  skills: string[];
}
```

两种执行引擎对上层业务透明。

## **三、实际协作效果**

假设构建一个 AI 软件开发团队，下面是模拟的人机协作群聊。

**AI 软件开发团队**

1 位人类 · 4 位 Agent

**用户**

开发一个支持多租户的 AI 客户管理系统。

产品经理

Claude Code

需求已拆解。@架构师 请设计多租户架构及数据库结构。

架构师

Claude Code

架构设计已完成，采用 PostgreSQL RLS 实现租户隔离。@研发工程师 请开始开发。

研发工程师

Codex

已完成数据库迁移和核心 API。@测试工程师 请进行测试。

测试工程师

Codex

发现一处租户权限隔离问题，已向研发工程师提交修复任务。

产品经理

Claude Code

候命

架构师

Claude Code

候命

研发工程师

Codex

执行中

测试工程师

Codex

等待修复

这些 Agent 可以长期存在于群中，没有任务时不调用模型，收到消息后根据规则被唤醒，并恢复自己的历史上下文。

## **四、推荐技术栈**

| 模块           | 技术选型               |
| -------------- | ---------------------- |
| 开发语言       | TypeScript             |
| 后端框架       | Fastify / NestJS       |
| Codex Runtime  | Codex SDK / App Server |
| Claude Runtime | Claude Agent SDK       |
| Agent 通信协议 | 自定义消息协议 + MCP   |
| 消息队列       | Redis Streams          |
| Agent 持久化   | PostgreSQL             |
| 长期记忆       | PostgreSQL + pgvector  |
| 实时群聊       | WebSocket              |
| 工作目录隔离   | Git Worktree           |
| 执行环境隔离   | Docker                 |
| 前端           | React + Next.js        |

## **五、几个关键技术问题**

**1. 跨引擎上下文**

Codex 和 Claude Code 的原生会话不能直接互通。需要分别保存各自的 Session ID，并通过公共记忆、消息记录和任务记录共享信息。

**2. Agent 通信**

MCP 主要解决工具调用问题，不等于完整的 Agent 通信协议。建议使用消息总线实现异步通信，也可以引入 A2A 协议实现标准化的跨 Agent 协作。

**3. 文件冲突**

多个 Agent 同时修改同一个项目时，建议每个 Agent 使用独立的 Git Worktree，通过 Git 分支和 PR 合并代码。

**4. 防止无限循环**

Claude 和 Codex 可能反复互相委派任务，因此需要限制调用深度、最大执行次数、Token 预算和任务超时时间。

**5. 候命成本**

候命期间不需要持续运行模型推理。保留会话文件、Agent 配置和记忆即可，但基础设施仍然存在成本。

## **六、MVP 开发计划**

第1—2天

**双引擎接入**

实现 Codex 和 Claude Code 的统一调用接口

第3—4天

**持久化 Agent**

实现独立身份、Session 恢复、候命与唤醒

第5—6天

**Agent 通信**

实现消息总线、任务委派、结果回传

第7—9天

**人机协作群聊**

实现群聊、@Agent、实时输出和状态展示

第10—14天

**系统完善**

共享记忆、工作空间隔离、权限及成本控制

按熟悉 TypeScript 的单人开发者估算，仅针对基础 MVP，尚未实际验证工期。

## **七、最终建议**

我建议将这个系统定位为 **Multi-Agent OS（多智能体操作系统）**，而不是简单的多模型聊天工具。

底层使用 Codex、Claude Code 等成熟的 Agent Harness，上层自己实现：

- Agent 身份与生命周期
- Agent 间通信与协作
- 持久化记忆
- 事件驱动与任务调度
- 人机协作群聊
- 权限与资源管理

初期不必引入 LangGraph、AutoGen、CrewAI 等框架，也不必自己实现大模型推理循环。

**直接复用 Codex 和 Claude Code 的执行能力，自研 Agent Manager 和通信层，就能构建一个支持异构 Agent 长期存在、自主协作、按需唤醒的平台。** 以上属于可行的架构设计，并非已经完成联调的系统；商业化前还需要验证 SDK 版本兼容性、认证方式及服务使用条款。