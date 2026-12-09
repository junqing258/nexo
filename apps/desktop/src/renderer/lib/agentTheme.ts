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
  /** OpenAI editorial gradient mesh class (strictly for in-content artwork & avatars) */
  meshClass: string;
  /** Subtle warm artwork accent hex from OpenAI DESIGN.md imagery palette */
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
    meshClass: "oai-mesh-sunrise",
    artworkHex: "#ff9365",
    tag: "需求拆解与验收标准",
  },
  architect: {
    meshClass: "oai-mesh-dusk",
    artworkHex: "#8a3a6f",
    tag: "架构方案与 ADR 沉淀",
  },
  developer: {
    meshClass: "oai-mesh-amber",
    artworkHex: "#c93b00",
    tag: "独立 Worktree 编码",
  },
  qa: {
    meshClass: "oai-mesh-plum",
    artworkHex: "#8a3a6f",
    tag: "边界测试与回归验证",
  },
  chief: {
    meshClass: "oai-mesh-obsidian",
    artworkHex: "#000000",
    tag: "全局统筹与里程碑",
  },
  reviewer: {
    meshClass: "oai-mesh-dusk",
    artworkHex: "#8a3a6f",
    tag: "代码审查与质量把关",
  },
  frontend: {
    meshClass: "oai-mesh-sunrise",
    artworkHex: "#ff9365",
    tag: "界面交互与组件开发",
  },
  devops: {
    meshClass: "oai-mesh-amber",
    artworkHex: "#c93b00",
    tag: "流水线构建与发布运维",
  },
};

const FALLBACK_PALETTE: AgentVisualIdentity[] = [
  { meshClass: "oai-mesh-sunrise", artworkHex: "#ff9365", tag: "协作 Agent" },
  { meshClass: "oai-mesh-dusk", artworkHex: "#8a3a6f", tag: "协作 Agent" },
  { meshClass: "oai-mesh-amber", artworkHex: "#c93b00", tag: "协作 Agent" },
  { meshClass: "oai-mesh-plum", artworkHex: "#8a3a6f", tag: "协作 Agent" },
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
