import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSkillsPromptSection,
  deleteNexoSkill,
  discoverSkills,
  parseSkillMarkdown,
  resolveAgentSkills,
  upsertNexoSkill,
} from "../skills.js";

describe("@nexo/runtime-core Skills", () => {
  it("parses SKILL.md frontmatter including multiline descriptions", () => {
    const parsed = parseSkillMarkdown(
      [
        "---",
        "name: Security Review",
        "description: >",
        "  Audit SQL queries and",
        "  authentication boundaries.",
        "---",
        "",
        "## Steps",
        "1. Inspect RLS policies.",
      ].join("\n"),
      "security-review"
    );

    expect(parsed.name).toBe("Security Review");
    expect(parsed.description).toBe("Audit SQL queries and authentication boundaries.");
    expect(parsed.body).toContain("Inspect RLS policies.");
  });

  it("discovers skills with project > nexo > user priority and manages custom skills", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-skills-test-"));
    const repoDir = path.join(tmpRoot, "repo");
    const dataDir = path.join(tmpRoot, "data");
    const homeDir = path.join(tmpRoot, "home");

    try {
      // User global skill
      const userSkillDir = path.join(homeDir, ".agents", "skills", "shared-skill");
      fs.mkdirSync(userSkillDir, { recursive: true });
      fs.writeFileSync(
        path.join(userSkillDir, "SKILL.md"),
        "---\nname: shared-skill\ndescription: From user\n---\nUser body"
      );

      // Project skill with same id overrides user skill
      const projSkillDir = path.join(repoDir, ".claude", "skills", "shared-skill");
      fs.mkdirSync(projSkillDir, { recursive: true });
      fs.writeFileSync(
        path.join(projSkillDir, "SKILL.md"),
        "---\nname: Shared Skill\ndescription: From project\n---\nProject body"
      );

      // Create Nexo custom skill via upsertNexoSkill
      const custom = upsertNexoSkill(dataDir, {
        id: "sql-audit",
        name: "SQL 安全审计",
        description: "检查多租户 SQL 与 RLS 策略",
        body: "1. 检查所有表是否启用 RLS。",
      });
      expect(custom.source).toBe("nexo");
      expect(fs.existsSync(custom.filePath)).toBe(true);

      const discovered = discoverSkills({ repoPath: repoDir, dataDir, homeDir, includeBody: true });
      expect(discovered).toHaveLength(2);
      expect(discovered[0]!.id).toBe("shared-skill");
      expect(discovered[0]!.source).toBe("project");
      expect(discovered[0]!.description).toBe("From project");
      expect(discovered[1]!.id).toBe("sql-audit");
      expect(discovered[1]!.source).toBe("nexo");

      const resolved = resolveAgentSkills(["sql-audit", "typescript"], discovered);
      expect(resolved.matchedSkills).toHaveLength(1);
      expect(resolved.matchedSkills[0]!.id).toBe("sql-audit");
      expect(resolved.unmatchedTags).toEqual(["typescript"]);
      expect(resolved.skillDirectories).toEqual([custom.dirPath]);

      const promptSection = buildSkillsPromptSection(["sql-audit", "typescript"], resolved.matchedSkills);
      expect(promptSection).toContain("SQL 安全审计");
      expect(promptSection).toContain(custom.filePath);
      expect(promptSection).toContain("typescript");

      deleteNexoSkill(dataDir, "sql-audit");
      expect(fs.existsSync(custom.filePath)).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
