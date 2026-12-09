import {
  Bot,
  Bug,
  ClipboardList,
  Code2,
  Crown,
  Database,
  Network,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { Agent } from "@nexo/shared";

export interface AgentVisualIdentity {
  /** Refined botanical/mineral studio avatar gradient */
  meshClass: string;
  /** Soft airy tinted background for role preview cards */
  tintClass: string;
  /** Subtle accent hex for visual markers */
  artworkHex: string;
  /** Concise editorial role caption */
  tag: string;
}

export interface AgentIconOption {
  id: string;
  label: string;
  icon: LucideIcon;
}

export const AGENT_ICON_OPTIONS: AgentIconOption[] = [
  { id: "bot", label: "通用", icon: Bot },
  { id: "clipboard-list", label: "产品", icon: ClipboardList },
  { id: "network", label: "架构", icon: Network },
  { id: "code-2", label: "研发", icon: Code2 },
  { id: "bug", label: "测试", icon: Bug },
  { id: "crown", label: "统筹", icon: Crown },
  { id: "shield-check", label: "审查", icon: ShieldCheck },
  { id: "sparkles", label: "前端", icon: Sparkles },
  { id: "terminal", label: "运维", icon: Terminal },
  { id: "database", label: "数据", icon: Database },
  { id: "search", label: "调研", icon: Search },
  { id: "wrench", label: "工具", icon: Wrench },
];

const ICON_MAP = new Map<string, LucideIcon>(AGENT_ICON_OPTIONS.map((opt) => [opt.id, opt.icon]));

export function resolveAgentIcon(icon: string): LucideIcon {
  return ICON_MAP.get(icon) ?? Bot;
}

const ROLE_IDENTITY: Record<string, AgentVisualIdentity> = {
  pm: {
    meshClass: "studio-avatar-jade",
    tintClass: "studio-tint-jade",
    artworkHex: "#1e9e72",
    tag: "需求拆解与验收标准",
  },
  architect: {
    meshClass: "studio-avatar-slate",
    tintClass: "studio-tint-slate",
    artworkHex: "#48586b",
    tag: "架构方案与 ADR 沉淀",
  },
  developer: {
    meshClass: "studio-avatar-teal",
    tintClass: "studio-tint-teal",
    artworkHex: "#1f8f9e",
    tag: "独立 Worktree 编码",
  },
  qa: {
    meshClass: "studio-avatar-sage",
    tintClass: "studio-tint-sage",
    artworkHex: "#3e8e68",
    tag: "边界测试与回归验证",
  },
  chief: {
    meshClass: "studio-avatar-obsidian",
    tintClass: "studio-tint-obsidian",
    artworkHex: "#18181b",
    tag: "全局统筹与里程碑",
  },
  reviewer: {
    meshClass: "studio-avatar-indigo",
    tintClass: "studio-tint-indigo",
    artworkHex: "#5060b2",
    tag: "代码审查与质量把关",
  },
  frontend: {
    meshClass: "studio-avatar-jade",
    tintClass: "studio-tint-jade",
    artworkHex: "#1e9e72",
    tag: "界面交互与组件开发",
  },
  devops: {
    meshClass: "studio-avatar-teal",
    tintClass: "studio-tint-teal",
    artworkHex: "#1f8f9e",
    tag: "流水线构建与发布运维",
  },
};

const FALLBACK_PALETTE: AgentVisualIdentity[] = [
  { meshClass: "studio-avatar-jade", tintClass: "studio-tint-jade", artworkHex: "#1e9e72", tag: "协作 Agent" },
  { meshClass: "studio-avatar-teal", tintClass: "studio-tint-teal", artworkHex: "#1f8f9e", tag: "协作 Agent" },
  { meshClass: "studio-avatar-sage", tintClass: "studio-tint-sage", artworkHex: "#3e8e68", tag: "协作 Agent" },
  { meshClass: "studio-avatar-slate", tintClass: "studio-tint-slate", artworkHex: "#48586b", tag: "协作 Agent" },
];

export function getAgentVisualIdentity(agent: Pick<Agent, "role" | "accentColor">, index = 0): AgentVisualIdentity {
  const mapped = ROLE_IDENTITY[agent.role];
  if (mapped) return mapped;
  return FALLBACK_PALETTE[index % FALLBACK_PALETTE.length]!;
}

/** Strip Electron IPC wrapper prefix when displaying backend validation errors. */
export function formatIpcError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, "").trim() || "操作失败，请重试";
}
