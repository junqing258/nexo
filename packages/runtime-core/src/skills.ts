import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SkillDefinition, SkillSource, UpsertSkillInput } from "@nexo/shared";

interface ParsedSkillMarkdown {
  name: string;
  description: string;
  body: string;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseSkillMarkdown(raw: string, fallbackName: string): ParsedSkillMarkdown {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      name: fallbackName,
      description: "",
      body: normalized.trim(),
    };
  }

  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx < 0) {
    return {
      name: fallbackName,
      description: "",
      body: normalized.trim(),
    };
  }

  const frontmatter = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, "").trim();
  const lines = frontmatter.split("\n");

  let name = fallbackName;
  let description = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;

    const key = match[1]!.toLowerCase();
    const rest = match[2] ?? "";

    if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
        i += 1;
        blockLines.push(lines[i]!.trim());
      }
      const joined = rest.startsWith("|") ? blockLines.join("\n") : blockLines.join(" ");
      if (key === "name" && joined) name = joined;
      if (key === "description") description = joined;
    } else {
      const value = unquoteYamlValue(rest);
      if (key === "name" && value) name = value;
      if (key === "description") description = value;
    }
  }

  return { name, description, body };
}

export function slugifySkillId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug || slug === "." || slug === "..") {
    throw new Error("Skill 标识无效，请使用英文、数字、连字符或下划线");
  }
  return slug;
}

export function discoverSkills(opts: {
  repoPath?: string | null;
  dataDir?: string | null;
  homeDir?: string;
  includeBody?: boolean;
}): SkillDefinition[] {
  const home = opts.homeDir ?? os.homedir();
  const roots: Array<{ dir: string; source: SkillSource }> = [];

  if (opts.repoPath) {
    roots.push(
      { dir: path.join(opts.repoPath, ".claude", "skills"), source: "project" },
      { dir: path.join(opts.repoPath, ".agents", "skills"), source: "project" },
      { dir: path.join(opts.repoPath, ".codex", "skills"), source: "project" }
    );
  }
  if (opts.dataDir) {
    roots.push({ dir: path.join(opts.dataDir, "skills"), source: "nexo" });
  }
  roots.push(
    { dir: path.join(home, ".claude", "skills"), source: "user" },
    { dir: path.join(home, ".agents", "skills"), source: "user" },
    { dir: path.join(home, ".codex", "skills"), source: "user" }
  );

  const seen = new Set<string>();
  const results: SkillDefinition[] = [];

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(root.dir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const dirPath = path.join(root.dir, entry);
      const filePath = path.join(dirPath, "SKILL.md");
      try {
        if (!fs.statSync(dirPath).isDirectory()) continue;
        if (!fs.statSync(filePath).isFile()) continue;
      } catch {
        continue;
      }

      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = parseSkillMarkdown(raw, entry);
      const id = entry;
      const dedupeKey = id.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      results.push({
        id,
        name: parsed.name || entry,
        description: parsed.description,
        source: root.source,
        filePath,
        dirPath,
        ...(opts.includeBody ? { body: parsed.body } : {}),
      });
    }
  }

  const order: Record<SkillSource, number> = { project: 0, nexo: 1, user: 2 };
  return results.sort((a, b) => {
    const diff = order[a.source] - order[b.source];
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

export function resolveAgentSkills(
  agentSkillIds: string[],
  discoveredSkills: SkillDefinition[]
): {
  matchedSkills: SkillDefinition[];
  unmatchedTags: string[];
  skillDirectories: string[];
} {
  const byId = new Map<string, SkillDefinition>();
  const byName = new Map<string, SkillDefinition>();
  for (const skill of discoveredSkills) {
    byId.set(skill.id.toLowerCase(), skill);
    byName.set(skill.name.toLowerCase(), skill);
  }

  const matchedSkills: SkillDefinition[] = [];
  const seenIds = new Set<string>();
  const unmatchedTags: string[] = [];

  for (const raw of agentSkillIds) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const found = byId.get(key) ?? byName.get(key);
    if (found) {
      if (!seenIds.has(found.id)) {
        seenIds.add(found.id);
        matchedSkills.push(found);
      }
    } else {
      unmatchedTags.push(raw.trim());
    }
  }

  const skillDirectories = Array.from(new Set(matchedSkills.map((s) => s.dirPath)));
  return { matchedSkills, unmatchedTags, skillDirectories };
}

export function buildSkillsPromptSection(
  allowedSkills: string[],
  resolvedSkills: SkillDefinition[] = []
): string {
  const { matchedSkills, unmatchedTags } = resolveAgentSkills(allowedSkills, resolvedSkills);
  if (matchedSkills.length === 0 && unmatchedTags.length === 0) {
    return "";
  }

  const lines: string[] = ["", "## 可用技能（Skills）"];

  if (matchedSkills.length > 0) {
    lines.push(
      "以下技能已为当前 Agent 启用。当任务与某个技能相关时，请先使用文件读取工具读取对应的 `SKILL.md` 说明文件并严格遵循其中的步骤与约定："
    );
    for (const skill of matchedSkills) {
      const desc = skill.description ? `: ${skill.description}` : "";
      lines.push(`- **${skill.name}** (\`${skill.filePath}\`)${desc}`);
    }
  }

  if (unmatchedTags.length > 0) {
    lines.push(`- 擅长领域标签：${unmatchedTags.join(", ")}`);
  }

  return lines.join("\n");
}

function escapeYamlScalar(value: string): string {
  const cleaned = value.replace(/\r?\n/g, " ").trim();
  if (/[:#[\]{}&*!|>'"%@`]/.test(cleaned) || cleaned.includes("  ")) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

export function upsertNexoSkill(dataDir: string, input: UpsertSkillInput): SkillDefinition {
  const name = input.name.trim();
  const description = input.description.trim();
  const body = input.body.trim();
  if (!name) throw new Error("Skill 名称不能为空");
  if (!body) throw new Error("Skill 指令正文不能为空");

  const id = slugifySkillId(input.id?.trim() || name);
  const skillsRoot = path.resolve(dataDir, "skills");
  const dirPath = path.resolve(skillsRoot, id);
  if (!dirPath.startsWith(`${skillsRoot}${path.sep}`)) {
    throw new Error("非法的 Skill 路径");
  }

  fs.mkdirSync(dirPath, { recursive: true });
  const filePath = path.join(dirPath, "SKILL.md");
  const markdown = [
    "---",
    `name: ${escapeYamlScalar(name)}`,
    `description: ${escapeYamlScalar(description)}`,
    "---",
    "",
    body,
    "",
  ].join("\n");
  fs.writeFileSync(filePath, markdown, "utf8");

  return {
    id,
    name,
    description,
    source: "nexo",
    filePath,
    dirPath,
    body,
  };
}

export function deleteNexoSkill(dataDir: string, skillId: string): void {
  const id = slugifySkillId(skillId);
  const skillsRoot = path.resolve(dataDir, "skills");
  const dirPath = path.resolve(skillsRoot, id);
  if (!dirPath.startsWith(`${skillsRoot}${path.sep}`)) {
    throw new Error("非法的 Skill 路径");
  }
  if (!fs.existsSync(dirPath)) {
    throw new Error(`未找到 Nexo 自定义 Skill：${id}`);
  }
  fs.rmSync(dirPath, { recursive: true, force: true });
}
