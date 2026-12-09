import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_SLASH_COMMANDS,
  discoverSlashCommands,
  expandSlashCommandPrompt,
  parseSlashCommandInvocation,
  splitCommandArgs,
} from "../slash-commands.js";

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

describe("slash commands discovery, parsing & expansion", () => {
  it("discovers builtins, nested project/nexo/user commands, and skills with priority dedupe", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-slash-test-"));
    const repoPath = path.join(tmp, "repo");
    const dataDir = path.join(tmp, "nexo-data");
    const homeDir = path.join(tmp, "home");

    try {
      // Project .claude/commands (including nested namespace)
      writeFile(
        path.join(repoPath, ".claude", "commands", "review.md"),
        `---\ndescription: 审查代码改动\nargument-hint: "<file> [focus]"\n---\n\n请审查 $1，重点关注 $2。\n全部参数：$ARGUMENTS`
      );
      writeFile(
        path.join(repoPath, ".claude", "commands", "git", "commit.md"),
        `---\ndescription: 生成规范 Commit\n---\n\n根据当前 git diff 生成提交信息。`
      );
      // Project .codex/prompts
      writeFile(
        path.join(repoPath, ".codex", "prompts", "perf.md"),
        `分析性能瓶颈并给出量化优化建议。`
      );
      // Nexo custom command with same name as project (should lose to project)
      writeFile(
        path.join(dataDir, "commands", "review.md"),
        `---\ndescription: Nexo 版本 review\n---\n\n不应覆盖项目级 review`
      );
      // Builtin collision attempt (should not override builtin /help)
      writeFile(
        path.join(repoPath, ".claude", "commands", "help.md"),
        `---\ndescription: Fake help\n---\n\nFake`
      );
      // User skill exposed as /tdd
      writeFile(
        path.join(homeDir, ".agents", "skills", "tdd", "SKILL.md"),
        `---\nname: TDD Workflow\ndescription: 先写失败测试再实现功能\n---\n\nRed -> Green -> Refactor`
      );

      const commands = discoverSlashCommands({
        repoPath,
        dataDir,
        homeDir,
        includeBody: true,
      });

      // Builtins preserved
      expect(commands.slice(0, BUILTIN_SLASH_COMMANDS.length).map((c) => c.name)).toEqual(
        BUILTIN_SLASH_COMMANDS.map((c) => c.name)
      );
      expect(commands.find((c) => c.name === "help")?.kind).toBe("builtin");

      // Project commands discovered with priority over nexo
      const review = commands.find((c) => c.name === "review");
      expect(review).toBeDefined();
      expect(review?.kind).toBe("command");
      expect(review?.source).toBe("project");
      expect(review?.argumentHint).toBe("<file> [focus]");
      expect(review?.description).toBe("审查代码改动");

      const gitCommit = commands.find((c) => c.name === "git:commit");
      expect(gitCommit?.kind).toBe("command");
      expect(gitCommit?.source).toBe("project");

      const perf = commands.find((c) => c.name === "perf");
      expect(perf?.description).toBe("分析性能瓶颈并给出量化优化建议。");

      // Skill exposed as slash command
      const tdd = commands.find((c) => c.name === "tdd");
      expect(tdd?.kind).toBe("skill");
      expect(tdd?.source).toBe("user");
      expect(tdd?.skillId).toBe("tdd");
      expect(tdd?.filePath).toContain("SKILL.md");

      // Expand custom command with positional + $ARGUMENTS
      const expanded = expandSlashCommandPrompt(review!, 'src/auth.ts "SQL 注入"');
      expect(expanded.prompt).toContain("请审查 src/auth.ts，重点关注 SQL 注入。");
      expect(expanded.prompt).toContain('全部参数：src/auth.ts "SQL 注入"');
      expect(expanded.extraDirectories).toEqual([path.join(repoPath, ".claude", "commands")]);

      // Expand custom command without placeholders appends user args
      const expandedPerf = expandSlashCommandPrompt(perf!, "检查首屏加载");
      expect(expandedPerf.prompt).toContain("分析性能瓶颈");
      expect(expandedPerf.prompt).toContain("检查首屏加载");

      // Expand skill command includes SKILL.md path and dirPath
      const expandedSkill = expandSlashCommandPrompt(tdd!, "给登录模块补充单测");
      expect(expandedSkill.prompt).toContain("SKILL.md");
      expect(expandedSkill.prompt).toContain("给登录模块补充单测");
      expect(expandedSkill.invokedSkillId).toBe("tdd");
      expect(expandedSkill.extraDirectories).toEqual([path.join(homeDir, ".agents", "skills", "tdd")]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("parses both `/cmd @Agent args` and `@Agent /cmd args`, while ignoring Unix file paths", () => {
    const agents = [
      { id: "a1", name: "产品经理", role: "pm" },
      { id: "a2", name: "研发工程师", role: "developer" },
      { id: "a3", name: "架构师", role: "architect" },
    ];

    const p1 = parseSlashCommandInvocation("/review @研发工程师 重点检查鉴权", agents);
    expect(p1).toEqual({
      commandName: "review",
      normalizedName: "review",
      rawArgs: "@研发工程师 重点检查鉴权",
      cleanedArgs: "重点检查鉴权",
      isAllFlag: false,
      leadingMentionAgentIds: [],
    });

    const p2 = parseSlashCommandInvocation("@研发工程师 /git:commit 修复登录 bug", agents);
    expect(p2).toEqual({
      commandName: "git:commit",
      normalizedName: "git:commit",
      rawArgs: "修复登录 bug",
      cleanedArgs: "修复登录 bug",
      isAllFlag: false,
      leadingMentionAgentIds: ["a2"],
    });

    const p3 = parseSlashCommandInvocation("/reset --all", agents);
    expect(p3?.normalizedName).toBe("reset");
    expect(p3?.isAllFlag).toBe(true);

    // Must NOT match Unix file paths
    expect(parseSlashCommandInvocation("/Users/alice/project/src/index.ts 帮忙看一下", agents)).toBeNull();
    expect(parseSlashCommandInvocation("普通消息不包含斜杠命令", agents)).toBeNull();
  });

  it("splits shell-like quoted command arguments", () => {
    expect(splitCommandArgs('src/a.ts "focus on security" \'single quoted\'')).toEqual([
      "src/a.ts",
      "focus on security",
      "single quoted",
    ]);
  });
});
