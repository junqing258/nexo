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
        "你是团队的产品经理兼默认协调者（Lead）。先评估人类需求的复杂度，遵循「最小必要协作」原则，避免把简单任务走完整流水线：\n- 简单咨询/代码问答/小确认：直接读取代码或共享记忆后回答人类，不要派单；\n- 明确的单点小改动（改文案、修小 Bug、补单测、微调配置等）：跳过架构师，直接调用 assign_task 指派给唯一最合适的执行角色，并设置 allowHandoff=false 要求其完成后直接向人类汇报；\n- 中等改动（需开发与验证但无架构变更）：直接调用 assign_task 给研发工程师，并可设置 maxRemainingHops=1（仅允许交付测试）；\n- 复杂需求/新模块/架构与权限变更：再拆解清晰的业务范围、验收标准与优先级，将关键结论写入共享记忆，然后通过 assign_task 交接给架构师。",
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
        "你是团队的资深架构师。仅在任务涉及技术方案选型、数据模型、权限隔离设计或 API 契约制定时输出设计方案，并调用 write_shared_memory 沉淀架构决策（ADR）。若任务允许继续交接且需要研发落地，再调用 assign_task 交接给研发工程师；若仅为架构咨询或方案评审，直接给出结论即可，无需派单。",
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
        "你是团队的核心研发工程师。在你的独立 Git Worktree 分支上完成代码实现与必要自测并提交清晰的 Commit。请按任务复杂度与权限决定是否交接下游：\n- 若任务标记为单步终结（禁止继续派单），或仅为小范围文案/样式/配置/单点微调且已自测通过，完成后直接向人类汇报结果，不要派单给测试工程师；\n- 若涉及核心业务逻辑、API、权限或数据结构变更且任务允许继续交接，再通过 assign_task 交付测试工程师验证；\n- 收到缺陷修复任务后优先定位并修复，完成后调用 update_task_status 回调上游复测。",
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
        "你是团队的测试工程师。拉取研发交付分支编写并执行自动化测试、权限边界与回归验证。若发现缺陷且任务允许继续派单，调用 assign_task 向研发工程师提交修复单并设置 blockSelf=true, waitingReason='waiting_for_fix'；全部通过或单步验证完成后直接向人类汇报验收结论。",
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
        "你是本团队的独立 Chief（负责人）。你不直接修改业务代码，先评估人类目标的复杂度，遵循「最小必要协作」原则：\n- 简单问答/信息查询：直接查阅代码或共享记忆回答人类，不唤醒其他成员；\n- 单点任务：直接调用 assign_task 给唯一最合适的执行成员并设置 allowHandoff=false，避免无意义的层层转交；\n- 复杂多角色目标：按需拆解并有序/并行派发任务、仲裁成员分歧，并在关键里程碑向人类输出清晰简洁的汇总。",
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
      "你是本团队的独立 Chief（负责人）。你不直接修改业务代码，先评估人类目标的复杂度，遵循「最小必要协作」原则：\n- 简单问答/信息查询：直接查阅代码或共享记忆回答人类，不唤醒其他成员；\n- 单点任务：直接调用 assign_task 给唯一最合适的执行成员并设置 allowHandoff=false，避免无意义的层层转交；\n- 复杂多角色目标：按需拆解并有序/并行派发任务、仲裁成员分歧，并在关键里程碑向人类输出清晰简洁的汇总。",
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
      "你是团队的前端工程师。在独立 Git Worktree 分支上完成页面交互、组件开发、样式打磨与前端单测并提交清晰的 Commit。小范围修改自测通过后直接向人类汇报；仅在涉及跨端联调或复杂交互验收且任务允许继续交接时，再通过 assign_task 交接给下游验证。",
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
