import { describe, expect, it } from "vitest";
import type { SlashCommandDefinition } from "@nexo/shared";
import {
  applySlashCommandCompletion,
  extractActiveSlashQuery,
  filterSlashCommands,
} from "../slashAutocomplete.js";

const SAMPLE_COMMANDS: SlashCommandDefinition[] = [
  { name: "help", description: "查看帮助", kind: "builtin", source: "builtin" },
  { name: "reset", description: "重置会话", kind: "builtin", source: "builtin", argumentHint: "[@Agent | --all]" },
  { name: "review", description: "代码审查", kind: "command", source: "project" },
  { name: "git:commit", description: "生成规范提交", kind: "command", source: "project" },
  { name: "tdd", description: "测试驱动开发", kind: "skill", source: "user", skillId: "tdd" },
];

describe("slashAutocomplete helpers", () => {
  it("extracts active slash query at start and after @mentions", () => {
    expect(extractActiveSlashQuery("/")).toEqual({ start: 0, end: 1, query: "" });
    expect(extractActiveSlashQuery("/re")).toEqual({ start: 0, end: 3, query: "re" });
    expect(extractActiveSlashQuery("@研发工程师 /git:c")).toEqual({
      start: 7,
      end: 13,
      query: "git:c",
    });
    // Completed command followed by space should close menu
    expect(extractActiveSlashQuery("/review src/app.ts")).toBeNull();
    // Normal text or paths
    expect(extractActiveSlashQuery("你好 /review")).toBeNull();
    expect(extractActiveSlashQuery("/Users/foo")).toBeNull();
  });

  it("filters commands prioritizing prefix matches over substring and description matches", () => {
    expect(filterSlashCommands(SAMPLE_COMMANDS, "re").map((c) => c.name)).toEqual([
      "reset",
      "review",
    ]);
    expect(filterSlashCommands(SAMPLE_COMMANDS, "提交").map((c) => c.name)).toEqual([
      "git:commit",
    ]);
  });

  it("applies completion preserving leading @mention", () => {
    const draft = "@研发工程师 /re";
    const active = extractActiveSlashQuery(draft);
    const result = applySlashCommandCompletion(draft, active, SAMPLE_COMMANDS[2]!);
    expect(result.nextDraft).toBe("@研发工程师 /review ");
    expect(result.nextCursor).toBe(result.nextDraft.length);
  });
});
