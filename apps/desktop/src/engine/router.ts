import type { Agent, Team } from "@nexo/shared";

export interface RoutingDecision {
  mode: "direct" | "coordinator" | "none";
  targetAgentIds: string[];
  systemHint?: string;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsMentionToken(content: string, rawToken: string): boolean {
  if (!rawToken) return false;
  const escaped = escapeRegExp(rawToken);
  const endsWithAsciiWord = /[a-zA-Z0-9_-]$/.test(rawToken);
  const pattern = endsWithAsciiWord
    ? `(?:^|[^a-zA-Z0-9._-])@${escaped}(?=$|[^a-zA-Z0-9._-])`
    : `(?:^|[^a-zA-Z0-9._-])@${escaped}`;
  return new RegExp(pattern).test(content);
}

/**
 * Extract agents mentioned via @Name or @role in message text.
 */
export function parseMentionedAgents(content: string, agents: Agent[]): Agent[] {
  const matched: Agent[] = [];
  const seen = new Set<string>();

  for (const agent of agents) {
    if (
      (containsMentionToken(content, agent.name) || containsMentionToken(content, agent.role)) &&
      !seen.has(agent.id)
    ) {
      seen.add(agent.id);
      matched.push(agent);
    }
  }
  return matched;
}

/**
 * Hybrid routing for 1 Human x N Agents:
 * 1. Explicit @Agent mention -> direct delivery (skip Chief/Lead).
 * 2. No explicit @mention -> deliver to team's Coordinator (role_lead or dedicated_chief).
 * 3. manual_only with no mention -> do not wake anyone; return gentle system hint.
 */
export function resolveTargetsForHumanMessage(
  team: Team,
  content: string,
  agents: Agent[]
): RoutingDecision {
  const mentioned = parseMentionedAgents(content, agents);
  if (mentioned.length > 0) {
    return {
      mode: "direct",
      targetAgentIds: mentioned.map((a) => a.id),
    };
  }

  if (team.coordinatorMode !== "manual_only") {
    const coordinator =
      agents.find((a) => a.id === team.coordinatorAgentId) ??
      agents.find((a) => a.isCoordinator);
    if (coordinator) {
      return {
        mode: "coordinator",
        targetAgentIds: [coordinator.id],
      };
    }
  }

  return {
    mode: "none",
    targetAgentIds: [],
    systemHint:
      team.coordinatorMode === "manual_only"
        ? "当前团队为纯手动路由模式，请使用 @角色名 指定要唤醒的 Agent。"
        : "当前团队尚未指定默认协调者，请在成员管理中指定协调者或使用 @角色名 指定要唤醒的 Agent。",
  };
}
