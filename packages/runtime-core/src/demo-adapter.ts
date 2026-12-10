import crypto from "node:crypto";
import { estimateModelContextWindow, type RuntimeKind } from "@nexo/shared";
import type { AgentRuntimeAdapter, RuntimeEvent, RuntimeExecutionInput } from "./types.js";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("Execution aborted"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Execution aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function callMcpTool(
  mcpServerUrl: string,
  token: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const res = await fetch(`${mcpServerUrl}/call`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ name: toolName, arguments: args }),
  });
  if (!res.ok) {
    throw new Error(`MCP tool ${toolName} failed with status ${res.status}`);
  }
  return res.json();
}

function extractTaskText(prompt: string): string {
  const taskMatch = prompt.match(/## 当前指派任务\n([\s\S]*?)(?:\n## |$)/);
  if (taskMatch?.[1]) return taskMatch[1];
  const cmdMatch = prompt.match(/## 当前指令\n([\s\S]*?)(?:\n## |$)/);
  if (cmdMatch?.[1]) return cmdMatch[1];
  return prompt;
}

/**
 * Interactive local demo runtime that exercises the real MCP server, task handoffs,
 * waiting_for_fix states, memory writes, and streaming UI without requiring API keys.
 */
export class DemoRuntimeAdapter implements AgentRuntimeAdapter {
  readonly kind: RuntimeKind;
  private readonly pendingApprovals = new Map<
    string,
    { resolve: (decision: { approved: boolean; note?: string }) => void }
  >();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly sessionContextTokens = new Map<string, number>();

  constructor(kind: RuntimeKind) {
    this.kind = kind;
  }

  async *execute(input: RuntimeExecutionInput): AsyncIterable<RuntimeEvent> {
    const controller = new AbortController();
    this.abortControllers.set(input.runId, controller);
    const onParentAbort = () => controller.abort();
    input.abortSignal.addEventListener("abort", onParentAbort, { once: true });

    const sessionId = input.sessionId ?? `demo-${this.kind}-${crypto.randomBytes(4).toString("hex")}`;
    yield { type: "session_ready", sessionId };

    try {
      const role = input.agentRole;
      const taskText = extractTaskText(input.prompt);
      const isTerminalMode = input.prompt.includes("单步终结模式");
      const isQuickCoordinator = input.prompt.includes("/quick 轻量直达模式");
      const isSimpleQuestion =
        /(你好|hello|hi|在吗|怎么启动|如何运行|什么意思|为什么|解释一下|介绍一下|查一下)/i.test(taskText) &&
        !/(开发|构建|多租户|系统|修复|修改|实现|重构)/i.test(taskText);
      const isSimpleSingleEdit =
        /(文案|错别字|typo|按钮|微调|注释|颜色|日志|rename)/i.test(taskText) &&
        !/(多租户|架构|数据库|迁移|权限隔离)/i.test(taskText);
      const isFixTask = taskText.includes("修复") || taskText.includes("权限隔离问题");
      const isRetest = taskText.includes("复测") || taskText.includes("修复完成");

      yield {
        type: "thinking_delta",
        text: `正在以 ${input.agentName}（${this.kind === "claude" ? "Claude Code" : "Codex"}）身份分析增量上下文并检索团队共享记忆...`,
      };
      await sleep(320, controller.signal);

      const agentsResp = (await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "list_agents", {})) as {
        agents?: Array<{ id: string; name: string; role: string }>;
      };
      const agents = agentsResp.agents ?? [];
      const findByRole = (r: string) => agents.find((a) => a.role === r);

      let finalText = "";

      if (role === "chief") {
        const pm = findByRole("pm");
        const dev = findByRole("developer");
        if (isTerminalMode || isSimpleQuestion) {
          finalText = "这是一个轻量咨询问题，已直接解答，无需唤醒其他成员。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
        } else if ((isSimpleSingleEdit || isQuickCoordinator) && dev) {
          finalText = `这是一个单点轻量改动，跳过中间环节直接指派给 ${dev.name} 单步完成。`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          yield { type: "tool_call_start", callId: "t1", toolName: "assign_task", argsSummary: `直派单步任务给 ${dev.name}` };
          await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
            toAgentId: dev.id,
            title: "单点轻量修改",
            description: taskText.slice(0, 300),
            allowHandoff: false,
          });
          yield { type: "tool_call_end", callId: "t1", toolName: "assign_task", ok: true, outputSummary: "已派单（单步终结）" };
        } else {
          finalText = `已统筹拆解目标并确立交付里程碑。${pm ? `@${pm.name} 请先输出需求拆解与验收边界。` : ""}`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          if (pm) {
            yield { type: "tool_call_start", callId: "t1", toolName: "assign_task", argsSummary: `分派给 ${pm.name}` };
            await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
              toAgentId: pm.id,
              title: "需求拆解与验收标准",
              description: taskText.slice(0, 300),
            });
            yield { type: "tool_call_end", callId: "t1", toolName: "assign_task", ok: true, outputSummary: "已派单" };
          }
        }
      } else if (role === "pm") {
        const architect = findByRole("architect");
        const dev = findByRole("developer");
        if (isTerminalMode || isSimpleQuestion) {
          finalText = "这是一个轻量咨询问题，已直接给出解答，无需启动后续研发流程。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
        } else if ((isSimpleSingleEdit || isQuickCoordinator) && dev) {
          finalText = `该需求属于单点轻量改动，无需 ${architect ? `@${architect.name}` : "架构师"} 介入，已直接指派给 ${dev.name} 独立完成并回复。`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          yield { type: "tool_call_start", callId: "t2", toolName: "assign_task", argsSummary: `直派单步任务给 ${dev.name}` };
          await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
            toAgentId: dev.id,
            title: "单点轻量修改",
            description: taskText.slice(0, 300),
            allowHandoff: false,
          });
          yield { type: "tool_call_end", callId: "t2", toolName: "assign_task", ok: true, outputSummary: "已派单（单步终结）" };
        } else {
          yield {
            type: "tool_call_start",
            callId: "m1",
            toolName: "write_shared_memory",
            argsSummary: "写入需求范围与租户核心场景",
          };
          await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "write_shared_memory", {
            category: "general",
            title: "多租户 AI CRM 核心需求范围",
            content: "支持多租户严格数据隔离、客户画像与跟进记录、角色权限边界与审计日志。",
          });
          yield { type: "tool_call_end", callId: "m1", toolName: "write_shared_memory", ok: true, outputSummary: "已写入共享记忆" };

          finalText = `需求已拆解。${architect ? `@${architect.name} 请设计多租户架构及数据库结构。` : ""}`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          if (architect) {
            yield { type: "tool_call_start", callId: "t2", toolName: "assign_task", argsSummary: `交接给 ${architect.name}` };
            await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
              toAgentId: architect.id,
              title: "多租户架构及数据库结构设计",
              description: "输出租户隔离机制与核心数据库 Schema 设计，并写入共享记忆。",
            });
            yield { type: "tool_call_end", callId: "t2", toolName: "assign_task", ok: true, outputSummary: "已派单" };
          }
        }
      } else if (role === "architect") {
        const dev = findByRole("developer");
        yield {
          type: "tool_call_start",
          callId: "m2",
          toolName: "write_shared_memory",
          argsSummary: "沉淀 ADR：PostgreSQL RLS 租户隔离方案",
        };
        await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "write_shared_memory", {
          category: "architecture_decision",
          title: "多租户隔离架构（PostgreSQL RLS）",
          content: "所有业务表强制携带 tenant_id 列，启用 PostgreSQL Row-Level Security 策略并在每次请求事务内设置 app.current_tenant_id。",
        });
        yield { type: "tool_call_end", callId: "m2", toolName: "write_shared_memory", ok: true, outputSummary: "ADR 已写入" };

        if (isTerminalMode) {
          finalText = "架构评估结论已整理完成，无需进一步派单。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
        } else {
          finalText = `架构设计已完成，采用 PostgreSQL RLS 实现租户隔离。${dev ? `@${dev.name} 请开始开发。` : ""}`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          if (dev) {
            yield { type: "tool_call_start", callId: "t3", toolName: "assign_task", argsSummary: `交接给 ${dev.name}` };
            await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
              toAgentId: dev.id,
              title: "实现数据库迁移与核心多租户 API",
              description: "按照共享记忆中的 PostgreSQL RLS 方案完成迁移脚本与客户管理核心 API。",
            });
            yield { type: "tool_call_end", callId: "t3", toolName: "assign_task", ok: true, outputSummary: "已派单" };
          }
        }
      } else if (role === "developer") {
        const qa = findByRole("qa");
        if (isTerminalMode) {
          yield {
            type: "tool_call_start",
            callId: "quick1",
            toolName: "apply_patch",
            argsSummary: "完成单点修改并自测通过",
          };
          await sleep(250, controller.signal);
          yield {
            type: "tool_call_end",
            callId: "quick1",
            toolName: "apply_patch",
            ok: true,
            outputSummary: "单点修改已完成",
          };
          finalText = "已完成本次单点修改并自测通过，直接向您汇报（未触发下游测试流程）。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
        } else if (isFixTask) {
          yield {
            type: "tool_call_start",
            callId: "fix1",
            toolName: "apply_patch",
            argsSummary: "补全 RLS WITH CHECK 策略与 tenant_id 中间件校验",
          };
          await sleep(600, controller.signal);
          yield {
            type: "tool_call_end",
            callId: "fix1",
            toolName: "apply_patch",
            ok: true,
            outputSummary: "已修复跨租户查询越权并提交 Commit",
          };
          finalText = `已修复租户权限隔离问题，补齐了 RLS 策略与回归单测。${qa ? `@${qa.name} 请复测验证。` : ""}`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          // Extract task id if present so update_task_status wakes the blocked QA agent
          const taskIdMatch = input.prompt.match(/Task ID:\s*([a-zA-Z0-9_-]+)/);
          if (taskIdMatch?.[1]) {
            await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "update_task_status", {
              taskId: taskIdMatch[1],
              status: "completed",
              summary: "修复完成：已补全 RLS WITH CHECK 与租户上下文校验，请复测。",
              branch: "nexo/dev/fix-rls",
              commitSha: "fix8a92",
            });
          }
        } else {
          yield {
            type: "tool_call_start",
            callId: "dev1",
            toolName: "read_shared_memory",
            argsSummary: "检索多租户架构与 RLS 设计",
          };
          await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "read_shared_memory", {
            query: "PostgreSQL RLS 租户隔离",
          });
          yield { type: "tool_call_end", callId: "dev1", toolName: "read_shared_memory", ok: true, outputSummary: "命中 1 条架构决策" };
          await sleep(500, controller.signal);

          finalText = `已完成数据库迁移和核心 API。${qa ? `@${qa.name} 请进行测试。` : ""}`;
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          if (qa) {
            yield { type: "tool_call_start", callId: "t4", toolName: "assign_task", argsSummary: `交接给 ${qa.name}` };
            await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
              toAgentId: qa.id,
              title: "验证多租户迁移与核心 API 权限隔离",
              description: "重点测试跨租户读写边界与 RLS 策略生效情况。",
              branch: "nexo/dev/rls-init",
              commitSha: "a1b2c3d",
            });
            yield { type: "tool_call_end", callId: "t4", toolName: "assign_task", ok: true, outputSummary: "已派单" };
          }
        }
      } else if (role === "qa") {
        const dev = findByRole("developer");
        if (isTerminalMode) {
          yield {
            type: "tool_call_start",
            callId: "qa_quick",
            toolName: "run_tests",
            argsSummary: "执行定向验证测试",
          };
          await sleep(300, controller.signal);
          yield {
            type: "tool_call_end",
            callId: "qa_quick",
            toolName: "run_tests",
            ok: true,
            outputSummary: "验证完成",
          };
          finalText = "已完成单步验证并整理测试结论，直接向您汇报。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
        } else if (isRetest) {
          yield {
            type: "tool_call_start",
            callId: "qa2",
            toolName: "run_tests",
            argsSummary: "执行多租户隔离与回归测试套件（18/18）",
          };
          await sleep(450, controller.signal);
          yield { type: "tool_call_end", callId: "qa2", toolName: "run_tests", ok: true, outputSummary: "18 passed, 0 failed" };

          finalText = "复测全部通过（18/18 项用例通过，跨租户权限隔离已验证无越权），可提交人类审阅 Diff 并确认合入。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
        } else {
          yield {
            type: "tool_call_start",
            callId: "qa1",
            toolName: "run_tests",
            argsSummary: "执行跨租户边界渗透测试",
          };
          await sleep(550, controller.signal);
          yield {
            type: "tool_call_end",
            callId: "qa1",
            toolName: "run_tests",
            ok: false,
            outputSummary: "FAILED: tenant B could query tenant A archived records",
          };

          finalText = "发现一处租户权限隔离问题，已向研发工程师提交修复任务。";
          for (const chunk of chunkText(finalText)) {
            yield { type: "text_delta", text: chunk };
            await sleep(45, controller.signal);
          }
          if (dev) {
            yield {
              type: "tool_call_start",
              callId: "t5",
              toolName: "assign_task",
              argsSummary: `向 ${dev.name} 提交修复任务（自身进入等待修复）`,
            };
            await callMcpTool(input.mcpServerUrl, input.mcpAuthToken, "assign_task", {
              toAgentId: dev.id,
              title: "修复租户权限隔离问题",
              description: "租户 B 在归档客户查询接口中未受 RLS WITH CHECK 限制，请补全策略与校验。",
              blockSelf: true,
              waitingReason: "waiting_for_fix",
            });
            yield {
              type: "tool_call_end",
              callId: "t5",
              toolName: "assign_task",
              ok: true,
              outputSummary: "已提交修复单并挂起等待修复",
            };
          }
        }
      } else {
        finalText = `已收到任务并处理完成（${input.agentName} · ${this.kind}）。`;
        for (const chunk of chunkText(finalText)) {
          yield { type: "text_delta", text: chunk };
          await sleep(45, controller.signal);
        }
      }

      const runInputTokens = 1200 + Math.floor(Math.random() * 600);
      const runOutputTokens = 320 + Math.floor(Math.random() * 240);
      const contextWindowTokens = estimateModelContextWindow(this.kind, input.model);
      const nextContextTokens = Math.min(
        contextWindowTokens,
        (this.sessionContextTokens.get(sessionId) ?? 0) + runInputTokens + runOutputTokens
      );
      this.sessionContextTokens.set(sessionId, nextContextTokens);

      yield {
        type: "usage_report",
        inputTokens: runInputTokens,
        outputTokens: runOutputTokens,
        costUsd: 0.008,
        contextUsedTokens: nextContextTokens,
        contextWindowTokens,
      };
      yield { type: "completed", finalText, sessionId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      yield {
        type: "failed",
        code: controller.signal.aborted ? "CANCELLED" : "DEMO_ERROR",
        message,
        recoverable: true,
      };
    } finally {
      input.abortSignal.removeEventListener("abort", onParentAbort);
      this.abortControllers.delete(input.runId);
    }
  }

  async respondApproval(runId: string, approvalId: string, approved: boolean, note?: string): Promise<void> {
    const entry = this.pendingApprovals.get(`${runId}:${approvalId}`);
    if (entry) {
      this.pendingApprovals.delete(`${runId}:${approvalId}`);
      entry.resolve({ approved, note });
    }
  }

  async cancel(runId: string): Promise<void> {
    this.abortControllers.get(runId)?.abort();
  }
}

function chunkText(text: string): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += 4) {
    chunks.push(text.slice(i, i + 4));
  }
  return chunks;
}
