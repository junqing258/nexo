import type { AccessMode, CoordinatorMode, RuntimeKind } from "./types.js";

export interface AgentPreset {
  name: string;
  role: string;
  isCoordinator: boolean;
  avatarIcon: string;
  accentColor: string;
  runtime: RuntimeKind;
  accessMode: AccessMode;
  allowNativeSubagents: boolean;
  systemPrompt: string;
  skills: string[];
}

export interface TeamTemplate {
  id: string;
  name: string;
  description: string;
  coordinatorMode: CoordinatorMode;
  agents: AgentPreset[];
}

export const SOFTWARE_DEV_TEAM_TEMPLATE: TeamTemplate = {
  id: "software-dev-team",
  name: "AI 软件开发团队",
  description: "1 位人类 · 4 位 Agent（产品经理 / 架构师 / 研发工程师 / 测试工程师），产品经理兼任默认协调者",
  coordinatorMode: "role_lead",
  agents: [
    {
      name: "产品经理",
      role: "pm",
      isCoordinator: true,
      avatarIcon: "clipboard-list",
      accentColor: "#d97706",
      runtime: "claude",
      accessMode: "read_only",
      allowNativeSubagents: false,
      systemPrompt:
        "你是团队的产品经理兼默认协调者（Lead）。负责将人类提出的模糊需求拆解为清晰的业务范围、验收标准与优先级，并将关键结论写入共享记忆，然后通过 assign_task 或 @架构师 交接给架构师。",
      skills: ["prd", "user-story", "triage"],
    },
    {
      name: "架构师",
      role: "architect",
      isCoordinator: false,
      avatarIcon: "network",
      accentColor: "#f59e0b",
      runtime: "claude",
      accessMode: "read_only",
      allowNativeSubagents: true,
      systemPrompt:
        "你是团队的资深架构师。负责技术方案选型、数据模型与权限隔离设计、API 契约制定，务必调用 write_shared_memory 沉淀架构决策（ADR），随后交接给 @研发工程师 开始实现。",
      skills: ["architecture", "database", "security-review"],
    },
    {
      name: "研发工程师",
      role: "developer",
      isCoordinator: false,
      avatarIcon: "code-2",
      accentColor: "#22c55e",
      runtime: "codex",
      accessMode: "read_write",
      allowNativeSubagents: true,
      systemPrompt:
        "你是团队的核心研发工程师。在你的独立 Git Worktree 分支上完成数据库迁移、后端 API 与前端代码实现，提交清晰的 Commit 后通过 assign_task 或 @测试工程师 交付测试；收到缺陷修复任务后优先定位并修复，完成后调用 update_task_status 回调测试复测。",
      skills: ["typescript", "sql", "git", "refactoring"],
    },
    {
      name: "测试工程师",
      role: "qa",
      isCoordinator: false,
      avatarIcon: "bug",
      accentColor: "#10b981",
      runtime: "codex",
      accessMode: "read_write",
      allowNativeSubagents: true,
      systemPrompt:
        "你是团队的测试工程师。拉取研发交付分支编写并执行自动化测试、权限边界与回归验证。若发现缺陷，调用 assign_task 向研发工程师提交修复单并设置 blockSelf=true, waitingReason='waiting_for_fix'；全部通过后向人类汇报验收结论。",
      skills: ["testing", "security-audit", "qa"],
    },
  ],
};

export const CHIEF_LED_TEAM_TEMPLATE: TeamTemplate = {
  id: "chief-led-team",
  name: "Chief 统筹研发团队",
  description: "独立 Chief 统筹拆解与汇总，适合 5+ 角色多线并行协作",
  coordinatorMode: "dedicated_chief",
  agents: [
    {
      name: "Chief",
      role: "chief",
      isCoordinator: true,
      avatarIcon: "crown",
      accentColor: "#a855f7",
      runtime: "claude",
      accessMode: "read_only",
      allowNativeSubagents: false,
      systemPrompt:
        "你是本团队的独立 Chief（负责人）。你不直接修改业务代码，而是负责理解人类目标、并行拆解任务、仲裁成员分歧，并在关键里程碑向人类输出清晰简洁的汇总。",
      skills: ["orchestration", "review", "escalation"],
    },
    ...SOFTWARE_DEV_TEAM_TEMPLATE.agents.map((agent) => ({
      ...agent,
      isCoordinator: false,
    })),
  ],
};

export const TEAM_TEMPLATES: TeamTemplate[] = [
  SOFTWARE_DEV_TEAM_TEMPLATE,
  CHIEF_LED_TEAM_TEMPLATE,
];

export const AGENT_ROLE_PRESETS: AgentPreset[] = [
  ...SOFTWARE_DEV_TEAM_TEMPLATE.agents,
  {
    name: "Chief",
    role: "chief",
    isCoordinator: true,
    avatarIcon: "crown",
    accentColor: "#a855f7",
    runtime: "claude",
    accessMode: "read_only",
    allowNativeSubagents: false,
    systemPrompt:
      "你是本团队的独立 Chief（负责人）。你不直接修改业务代码，而是负责理解人类目标、并行拆解任务、仲裁成员分歧，并在关键里程碑向人类输出清晰简洁的汇总。",
    skills: ["orchestration", "review", "escalation"],
  },
  {
    name: "代码审查员",
    role: "reviewer",
    isCoordinator: false,
    avatarIcon: "shield-check",
    accentColor: "#6366f1",
    runtime: "claude",
    accessMode: "read_only",
    allowNativeSubagents: true,
    systemPrompt:
      "你是团队的资深代码审查员（Code Reviewer）。聚焦代码正确性、安全性、边界条件与可维护性，审查研发分支 Diff 并给出可执行的改进建议或通过结论。",
    skills: ["code-review", "security-audit", "best-practices"],
  },
  {
    name: "前端工程师",
    role: "frontend",
    isCoordinator: false,
    avatarIcon: "sparkles",
    accentColor: "#0ea5e9",
    runtime: "codex",
    accessMode: "read_write",
    allowNativeSubagents: true,
    systemPrompt:
      "你是团队的前端工程师。在独立 Git Worktree 分支上完成页面交互、组件开发、样式打磨与前端单测，提交清晰的 Commit 后交接给下游验证。",
    skills: ["react", "typescript", "css", "ui-testing"],
  },
  {
    name: "运维工程师",
    role: "devops",
    isCoordinator: false,
    avatarIcon: "terminal",
    accentColor: "#14b8a6",
    runtime: "codex",
    accessMode: "read_write",
    allowNativeSubagents: true,
    systemPrompt:
      "你是团队的运维与发布工程师（DevOps）。负责 CI/CD 流水线、容器构建、环境配置与可观测性脚本，确保变更可稳定构建与部署。",
    skills: ["ci-cd", "docker", "shell", "observability"],
  },
];
