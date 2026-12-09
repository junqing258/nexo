import { describe, expect, it } from "vitest";
import {
  CHIEF_LED_TEAM_TEMPLATE,
  getAgentStatusLabel,
  SOFTWARE_DEV_TEAM_TEMPLATE,
  TEAM_TEMPLATES,
} from "../index.js";

describe("@nexo/shared", () => {
  it("maps agent status and waiting reasons to localized Chinese labels", () => {
    expect(getAgentStatusLabel({ status: "idle", waitingReason: null })).toBe("候命");
    expect(getAgentStatusLabel({ status: "running", waitingReason: null })).toBe("执行中");
    expect(getAgentStatusLabel({ status: "waiting", waitingReason: "waiting_for_fix" })).toBe("等待修复");
    expect(getAgentStatusLabel({ status: "waiting", waitingReason: "waiting_for_approval" })).toBe("等待审批");
    expect(getAgentStatusLabel({ status: "waiting", waitingReason: "waiting_for_dependency" })).toBe("等待依赖");
    expect(getAgentStatusLabel({ status: "waiting", waitingReason: null })).toBe("等待中");
    expect(getAgentStatusLabel({ status: "paused", waitingReason: null })).toBe("已暂停");
    expect(getAgentStatusLabel({ status: "error", waitingReason: null })).toBe("异常");
  });

  it("defines valid preset templates with unique roles and safe subagent defaults", () => {
    expect(TEAM_TEMPLATES.length).toBeGreaterThanOrEqual(2);

    for (const tpl of TEAM_TEMPLATES) {
      const roles = tpl.agents.map((a) => a.role);
      expect(new Set(roles).size).toBe(roles.length);

      const coordinators = tpl.agents.filter((a) => a.isCoordinator);
      expect(coordinators).toHaveLength(1);
      expect(coordinators[0]!.allowNativeSubagents).toBe(false);
    }

    const devRoles = SOFTWARE_DEV_TEAM_TEMPLATE.agents.filter((a) => !a.isCoordinator);
    expect(devRoles.every((a) => a.allowNativeSubagents === true)).toBe(true);
    expect(CHIEF_LED_TEAM_TEMPLATE.coordinatorMode).toBe("dedicated_chief");
    expect(CHIEF_LED_TEAM_TEMPLATE.agents[0]?.role).toBe("chief");
  });
});
