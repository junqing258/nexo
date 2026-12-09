import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RuntimeKind, SessionLogEntry } from "@nexo/shared";

function walkJsonlNewestFirst(rootDir: string, predicate: (fileName: string) => boolean, maxDepth = 4): string | null {
  if (!fs.existsSync(rootDir)) return null;

  const walk = (dir: string, depth: number): string | null => {
    if (depth > maxDepth) return null;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    // Traverse reverse-alphabetical so newest YYYY/MM/DD dirs are visited first
    entries.sort((a, b) => b.name.localeCompare(a.name));

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(".jsonl") && predicate(entry.name)) {
        return fullPath;
      }
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        const hit = walk(path.join(dir, entry.name), depth + 1);
        if (hit) return hit;
      }
    }

    return null;
  };

  return walk(rootDir, 0);
}

/**
 * Locate the raw local JSONL session log file written by Codex CLI or Claude Code.
 */
export function findRuntimeSessionLogFile(
  runtime: RuntimeKind,
  sessionId: string | null | undefined,
  opts?: { homeDir?: string }
): string | null {
  if (!sessionId || sessionId.startsWith("demo-")) return null;
  const home = opts?.homeDir ?? os.homedir();

  if (runtime === "codex") {
    const sessionsRoot = path.join(home, ".codex", "sessions");
    return walkJsonlNewestFirst(sessionsRoot, (name) => name.includes(sessionId), 5);
  }

  const projectsRoot = path.join(home, ".claude", "projects");
  return walkJsonlNewestFirst(projectsRoot, (name) => name === `${sessionId}.jsonl` || name.includes(sessionId), 4);
}

function truncate(text: string, maxLen = 700): string {
  const cleaned = text.trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const obj = part as Record<string, unknown>;
          if (typeof obj.text === "string") return obj.text;
          if (typeof obj.thinking === "string") return obj.thinking;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return content ? JSON.stringify(content) : "";
}

/**
 * Parse a Codex or Claude JSONL session log into normalized diagnostic entries.
 */
export function parseRuntimeSessionLog(
  filePath: string,
  runtime: RuntimeKind,
  opts?: { limit?: number }
): SessionLogEntry[] {
  if (!fs.existsSync(filePath)) return [];
  const limit = opts?.limit ?? 120;

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }

  const lines = raw.split("\n");
  const entries: SessionLogEntry[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim();
    if (!line) continue;

    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const lineNumber = i + 1;
    const timestamp = typeof row.timestamp === "string" ? row.timestamp : null;

    if (runtime === "codex") {
      const rowType = String(row.type ?? "");
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      const payloadType = String(payload.type ?? "");

      if (rowType === "turn_context") {
        const sandbox = (payload.sandbox_policy ?? {}) as Record<string, unknown>;
        entries.push({
          lineNumber,
          timestamp,
          kind: "meta",
          title: "Turn 配置",
          detail: `model=${String(payload.model ?? "-")} · approval_policy=${String(payload.approval_policy ?? "-")} · sandbox=${String(sandbox.type ?? "-")} · cwd=${String(payload.cwd ?? "-")}`,
        });
      } else if (rowType === "event_msg" && payloadType === "item_completed") {
        const item = (payload.item ?? {}) as Record<string, unknown>;
        const itemType = String(item.type ?? "");
        if (itemType === "McpToolCall" || itemType === "mcp_tool_call") {
          const server = String(item.server ?? "mcp");
          const tool = String(item.tool ?? "tool");
          const status = String(item.status ?? "");
          const errObj = item.error as { message?: unknown } | undefined;
          const isErr = status === "failed" || Boolean(errObj);
          const detail = isErr
            ? String(errObj?.message ?? JSON.stringify(item.error ?? item))
            : JSON.stringify(item.arguments ?? {});
          entries.push({
            lineNumber,
            timestamp,
            kind: isErr ? "error" : "tool_result",
            title: `MCP ${server}.${tool}`,
            detail: truncate(detail),
            ok: !isErr,
          });
        } else if (itemType === "CommandExecution" || itemType === "command_execution") {
          const isErr = item.status === "failed";
          entries.push({
            lineNumber,
            timestamp,
            kind: isErr ? "error" : "tool_result",
            title: `命令执行 · ${truncate(String(item.command ?? ""), 80)}`,
            detail: truncate(String(item.aggregated_output ?? "")),
            ok: !isErr,
          });
        } else if (itemType === "FileChange" || itemType === "file_change") {
          const isErr = item.status === "failed";
          entries.push({
            lineNumber,
            timestamp,
            kind: isErr ? "error" : "tool_result",
            title: "文件变更",
            detail: truncate(JSON.stringify(item.changes ?? [])),
            ok: !isErr,
          });
        }
      } else if (
        rowType === "response_item" &&
        (payloadType === "custom_tool_call" || payloadType === "function_call")
      ) {
        entries.push({
          lineNumber,
          timestamp,
          kind: "tool_call",
          title: `调用工具 · ${String(payload.name ?? payloadType)}`,
          detail: truncate(String(payload.input ?? payload.arguments ?? "")),
        });
      } else if (
        rowType === "response_item" &&
        (payloadType === "custom_tool_call_output" || payloadType === "function_call_output")
      ) {
        const text = extractTextContent(payload.output);
        const isErr = text.includes('"isError":true') || text.includes("requires approval");
        entries.push({
          lineNumber,
          timestamp,
          kind: isErr ? "error" : "tool_result",
          title: "工具返回",
          detail: truncate(text),
          ok: !isErr,
        });
      } else if (rowType === "response_item" && payloadType === "message" && payload.role === "assistant") {
        const text = extractTextContent(payload.content);
        if (text) {
          entries.push({
            lineNumber,
            timestamp,
            kind: "message",
            title: "Assistant 输出",
            detail: truncate(text),
          });
        }
      }
      continue;
    }

    // Claude Code JSONL format
    const rowType = String(row.type ?? "");
    if (rowType === "assistant") {
      const msg = (row.message ?? {}) as Record<string, unknown>;
      const content = Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : [];
      for (const block of content) {
        if (block.type === "tool_use") {
          entries.push({
            lineNumber,
            timestamp,
            kind: "tool_call",
            title: `调用工具 · ${String(block.name ?? "tool")}`,
            detail: truncate(JSON.stringify(block.input ?? {})),
          });
        } else if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          entries.push({
            lineNumber,
            timestamp,
            kind: "message",
            title: "Assistant 输出",
            detail: truncate(block.text),
          });
        }
      }
    } else if (rowType === "user") {
      const msg = (row.message ?? {}) as Record<string, unknown>;
      const content = Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : [];
      for (const block of content) {
        if (block.type === "tool_result") {
          const isErr = block.is_error === true;
          entries.push({
            lineNumber,
            timestamp,
            kind: isErr ? "error" : "tool_result",
            title: `工具结果 · ${String(block.tool_use_id ?? "")}`,
            detail: truncate(extractTextContent(block.content)),
            ok: !isErr,
          });
        }
      }
    } else if (rowType === "system" && typeof row.subtype === "string") {
      entries.push({
        lineNumber,
        timestamp,
        kind: "meta",
        title: `System · ${row.subtype}`,
        detail: truncate(String(row.content ?? JSON.stringify({ model: row.model, cwd: row.cwd }))),
      });
    }
  }

  return entries.length > limit ? entries.slice(-limit) : entries;
}

/**
 * Read the latest authoritative per-turn context usage and model context window
 * from a Codex CLI session JSONL file (`event_msg` -> `token_count`).
 */
export function readCodexSessionContextUsage(
  sessionId: string | null | undefined,
  opts?: { homeDir?: string }
): { usedTokens: number; windowTokens: number } | null {
  const filePath = findRuntimeSessionLogFile("codex", sessionId, opts);
  if (!filePath || !fs.existsSync(filePath)) return null;

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (row.type !== "event_msg") continue;
    const payload = row.payload as Record<string, unknown> | undefined;
    if (!payload || payload.type !== "token_count") continue;
    const info = payload.info as Record<string, unknown> | undefined;
    if (!info || typeof info !== "object") continue;

    const windowTokens = Number(info.model_context_window ?? 0);
    const lastUsage = info.last_token_usage as Record<string, unknown> | undefined;
    if (!lastUsage || typeof lastUsage !== "object" || !Number.isFinite(windowTokens) || windowTokens <= 0) {
      continue;
    }

    const totalTokens = Number(lastUsage.total_tokens ?? 0);
    const fallbackSum = Number(lastUsage.input_tokens ?? 0) + Number(lastUsage.output_tokens ?? 0);
    const usedTokens = totalTokens > 0 ? totalTokens : fallbackSum;
    if (Number.isFinite(usedTokens) && usedTokens > 0) {
      return { usedTokens, windowTokens };
    }
  }

  return null;
}
