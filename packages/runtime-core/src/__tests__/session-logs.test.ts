import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findRuntimeSessionLogFile, parseRuntimeSessionLog } from "../session-logs.js";

describe("@nexo/runtime-core Session Logs", () => {
  it("locates and parses Codex and Claude JSONL session logs including tool errors", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-logs-home-"));
    try {
      // Seed a Codex session JSONL
      const codexDir = path.join(tmpHome, ".codex", "sessions", "2026", "12", "09");
      fs.mkdirSync(codexDir, { recursive: true });
      const codexId = "01a25a1b-7a3a-7713-837a-e41ef5238331";
      const codexFile = path.join(codexDir, `rollout-2026-12-09T17-21-21-${codexId}.jsonl`);
      fs.writeFileSync(
        codexFile,
        [
          JSON.stringify({
            timestamp: "2026-12-09T09:21:22Z",
            type: "turn_context",
            payload: {
              cwd: "/tmp/demo",
              model: "gpt-6.1-sol",
              approval_policy: "never",
              sandbox_policy: { type: "workspace-write" },
            },
          }),
          JSON.stringify({
            timestamp: "2026-12-09T09:25:07Z",
            type: "event_msg",
            payload: {
              type: "item_completed",
              item: {
                type: "McpToolCall",
                server: "nexo",
                tool: "send_message",
                status: "failed",
                error: { message: "MCP tool call requires approval, but approval policy is never" },
              },
            },
          }),
        ].join("\n"),
        "utf8"
      );

      expect(findRuntimeSessionLogFile("codex", codexId, { homeDir: tmpHome })).toBe(codexFile);
      expect(findRuntimeSessionLogFile("codex", "demo-codex-123", { homeDir: tmpHome })).toBeNull();

      const codexEntries = parseRuntimeSessionLog(codexFile, "codex");
      expect(codexEntries).toHaveLength(2);
      expect(codexEntries[0]!.kind).toBe("meta");
      expect(codexEntries[0]!.detail).toContain("approval_policy=never");
      expect(codexEntries[1]).toMatchObject({
        kind: "error",
        ok: false,
        title: "MCP nexo.send_message",
        detail: "MCP tool call requires approval, but approval policy is never",
      });

      // Seed a Claude Code session JSONL
      const claudeDir = path.join(tmpHome, ".claude", "projects", "-tmp-demo");
      fs.mkdirSync(claudeDir, { recursive: true });
      const claudeId = "5108ef53-699c-4df4-9059-08caf3059983";
      const claudeFile = path.join(claudeDir, `${claudeId}.jsonl`);
      fs.writeFileSync(
        claudeFile,
        [
          JSON.stringify({
            timestamp: "2026-12-09T09:20:15Z",
            type: "assistant",
            message: {
              content: [{ type: "tool_use", id: "call_1", name: "mcp__nexo__assign_task", input: { title: "Demo" } }],
            },
          }),
          JSON.stringify({
            timestamp: "2026-12-09T09:20:16Z",
            type: "user",
            message: {
              content: [{ type: "tool_result", tool_use_id: "call_1", is_error: true, content: "Permission denied" }],
            },
          }),
        ].join("\n"),
        "utf8"
      );

      expect(findRuntimeSessionLogFile("claude", claudeId, { homeDir: tmpHome })).toBe(claudeFile);
      const claudeEntries = parseRuntimeSessionLog(claudeFile, "claude");
      expect(claudeEntries).toHaveLength(2);
      expect(claudeEntries[0]!.kind).toBe("tool_call");
      expect(claudeEntries[1]).toMatchObject({
        kind: "error",
        ok: false,
        detail: "Permission denied",
      });
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
