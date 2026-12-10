import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  Agent,
  SlashCommandDefinition,
  SlashCommandSource,
} from "@nexo/shared";
import { discoverSkills } from "./skills.js";

export const BUILTIN_SLASH_COMMANDS: readonly SlashCommandDefinition[] = [
  {
    name: "help",
    description: "查看当前团队可用的 Slash Command 清单（内置命令、自定义命令与 Skills）",
    kind: "builtin",
    source: "builtin",
  },
  {
    name: "status",
    description: "查看当前团队成员状态、排队任务数与运行模式",
    kind: "builtin",
    source: "builtin",
  },
  {
    name: "reset",
    description: "重置指定 Agent 的底层会话上下文（默认协调者，传 --all 重置全员）",
    kind: "builtin",
    source: "builtin",
    argumentHint: "[@Agent | --all]",
  },
  {
    name: "pause",
    description: "暂停指定 Agent 并中止其当前运行（默认协调者，传 --all 暂停全员）",
    kind: "builtin",
    source: "builtin",
    argumentHint: "[@Agent | --all]",
  },
  {
    name: "resume",
    description: "恢复已暂停的 Agent 并继续处理排队任务（传 --all 恢复全员）",
    kind: "builtin",
    source: "builtin",
    argumentHint: "[@Agent | --all]",
  },
  {
    name: "cancel",
    description: "中止指定 Agent 当前正在执行的轮次，不进入暂停态（传 --all 中止全员）",
    kind: "builtin",
    source: "builtin",
    argumentHint: "[@Agent | --all]",
  },
  {
    name: "cost",
    description: "查看团队累计调用次数、Token 消耗与费用明细",
    kind: "builtin",
    source: "builtin",
  },
  {
    name: "memory",
    description: "查看/检索生效共享记忆，支持 `unverified` 查看 AI 待复核项，或 `add <分类> <标题> :: <内容>` 写入人类权威记忆",
    kind: "builtin",
    source: "builtin",
    argumentHint: "[关键词 | unverified | add <分类> <标题> :: <内容>]",
  },
  {
    name: "quick",
    description: "轻量直达模式：限制单步完成（指定 @Agent 时禁止继续派单，未指定时最多允许协调者转派 1 跳）",
    kind: "builtin",
    source: "builtin",
    argumentHint: "[@Agent] <任务说明>",
  },
] as const;

interface ParsedCommandMarkdown {
  name?: string;
  description: string;
  argumentHint?: string;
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

function deriveFallbackDescription(body: string): string {
  const lines = body.split("\n");
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("```")) continue;
    const cleaned = line.replace(/^[-*>\s]+/, "").trim();
    if (cleaned) {
      return cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned;
    }
  }
  return "自定义 Prompt 命令";
}

export function parseCommandMarkdown(raw: string): ParsedCommandMarkdown {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    const body = normalized.trim();
    return {
      description: deriveFallbackDescription(body),
      body,
    };
  }

  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx < 0) {
    const body = normalized.trim();
    return {
      description: deriveFallbackDescription(body),
      body,
    };
  }

  const frontmatter = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, "").trim();
  const lines = frontmatter.split("\n");

  let name: string | undefined;
  let description = "";
  let argumentHint: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;

    const key = match[1]!.toLowerCase();
    const rest = match[2] ?? "";

    let value: string;
    if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
        i += 1;
        blockLines.push(lines[i]!.trim());
      }
      value = rest.startsWith("|") ? blockLines.join("\n") : blockLines.join(" ");
    } else {
      value = unquoteYamlValue(rest);
    }

    if (key === "name" && value) name = value.replace(/^\/+/, "");
    if (key === "description" && value) description = value;
    if ((key === "argument-hint" || key === "argumenthint") && value) argumentHint = value;
  }

  return {
    name,
    description: description || deriveFallbackDescription(body),
    argumentHint,
    body,
  };
}

function collectMarkdownFiles(rootDir: string, maxDepth = 4): string[] {
  const files: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        files.push(fullPath);
      }
    }
  };

  if (fs.existsSync(rootDir)) {
    walk(rootDir, 0);
  }
  return files;
}

function normalizeCommandName(rawName: string): string | null {
  const cleaned = rawName
    .trim()
    .replace(/^\/+/, "")
    .replace(/\s+/g, "-");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function discoverCustomCommands(opts: {
  repoPath?: string | null;
  dataDir?: string | null;
  homeDir?: string;
  includeBody?: boolean;
}): SlashCommandDefinition[] {
  const home = opts.homeDir ?? os.homedir();
  const roots: Array<{ dir: string; source: Exclude<SlashCommandSource, "builtin"> }> = [];

  if (opts.repoPath) {
    roots.push(
      { dir: path.join(opts.repoPath, ".claude", "commands"), source: "project" },
      { dir: path.join(opts.repoPath, ".codex", "prompts"), source: "project" },
      { dir: path.join(opts.repoPath, ".agents", "commands"), source: "project" }
    );
  }
  if (opts.dataDir) {
    roots.push({ dir: path.join(opts.dataDir, "commands"), source: "nexo" });
  }
  roots.push(
    { dir: path.join(home, ".claude", "commands"), source: "user" },
    { dir: path.join(home, ".codex", "prompts"), source: "user" },
    { dir: path.join(home, ".agents", "commands"), source: "user" }
  );

  const seen = new Set<string>();
  const results: SlashCommandDefinition[] = [];

  for (const root of roots) {
    const mdFiles = collectMarkdownFiles(root.dir);
    for (const filePath of mdFiles) {
      let raw: string;
      try {
        raw = fs.readFileSync(filePath, "utf8");
      } catch {
        continue;
      }

      const rel = path.relative(root.dir, filePath);
      const withoutExt = rel.replace(/\.md$/i, "");
      const derivedName = withoutExt.split(path.sep).join(":");
      const parsed = parseCommandMarkdown(raw);
      const normalized = normalizeCommandName(parsed.name || derivedName);
      if (!normalized) continue;

      const dedupeKey = normalized.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      results.push({
        name: normalized,
        description: parsed.description,
        kind: "command",
        source: root.source,
        ...(parsed.argumentHint ? { argumentHint: parsed.argumentHint } : {}),
        filePath,
        dirPath: path.dirname(filePath),
        ...(opts.includeBody ? { body: parsed.body } : {}),
      });
    }
  }

  const order: Record<SlashCommandSource, number> = {
    builtin: 0,
    project: 1,
    nexo: 2,
    user: 3,
  };
  return results.sort((a, b) => {
    const diff = order[a.source] - order[b.source];
    return diff !== 0 ? diff : a.name.localeCompare(b.name);
  });
}

export function discoverSlashCommands(opts: {
  repoPath?: string | null;
  dataDir?: string | null;
  homeDir?: string;
  includeBody?: boolean;
}): SlashCommandDefinition[] {
  const results: SlashCommandDefinition[] = [...BUILTIN_SLASH_COMMANDS];
  const seen = new Set<string>(results.map((c) => c.name.toLowerCase()));

  const customCommands = discoverCustomCommands(opts);
  for (const cmd of customCommands) {
    const key = cmd.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(cmd);
  }

  const skills = discoverSkills({
    repoPath: opts.repoPath,
    dataDir: opts.dataDir,
    homeDir: opts.homeDir,
    includeBody: false,
  });
  for (const skill of skills) {
    const normalized = normalizeCommandName(skill.id);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      name: normalized,
      description: skill.description || `启用技能 ${skill.name}`,
      kind: "skill",
      source: skill.source,
      argumentHint: "[任务说明]",
      filePath: skill.filePath,
      dirPath: skill.dirPath,
      skillId: skill.id,
    });
  }

  return results;
}

export interface ParsedSlashCommand {
  commandName: string;
  normalizedName: string;
  rawArgs: string;
  cleanedArgs: string;
  isAllFlag: boolean;
  leadingMentionAgentIds: string[];
}

const SLASH_CMD_RE = /^\/([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?:(?:\s+)([\s\S]*))?$/;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMentionTokens(agents: Array<Pick<Agent, "id" | "name" | "role">>): Array<{
  token: string;
  agentId: string;
}> {
  const tokens: Array<{ token: string; agentId: string }> = [];
  for (const agent of agents) {
    if (agent.name) tokens.push({ token: `@${agent.name}`, agentId: agent.id });
    if (agent.role && agent.role !== agent.name) {
      tokens.push({ token: `@${agent.role}`, agentId: agent.id });
    }
  }
  // Match longer tokens first so prefix overlaps (e.g. @研发 vs @研发工程师) resolve cleanly
  return tokens.sort((a, b) => b.token.length - a.token.length);
}

/**
 * Parses both `/cmd [@Agent] [args]` and `@Agent [/cmd] [args]` forms.
 * Does NOT match file paths such as `/Users/name/file.ts` because a slash command token
 * must be followed by end-of-string or whitespace.
 */
export function parseSlashCommandInvocation(
  content: string,
  agents: Array<Pick<Agent, "id" | "name" | "role">> = []
): ParsedSlashCommand | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  const mentionTokens = buildMentionTokens(agents);
  let rest = trimmed;
  const leadingMentionAgentIds: string[] = [];

  if (!rest.startsWith("/")) {
    // Support `@Agent /cmd ...` (including multiple leading @mentions)
    while (rest.startsWith("@")) {
      let matched = false;
      for (const entry of mentionTokens) {
        if (rest.startsWith(entry.token)) {
          const after = rest.slice(entry.token.length);
          if (after.length === 0 || /^\s/.test(after)) {
            if (!leadingMentionAgentIds.includes(entry.agentId)) {
              leadingMentionAgentIds.push(entry.agentId);
            }
            rest = after.trimStart();
            matched = true;
            break;
          }
        }
      }
      if (!matched) break;
    }

    if (leadingMentionAgentIds.length === 0 || !rest.startsWith("/")) {
      return null;
    }
  }

  const cmdMatch = SLASH_CMD_RE.exec(rest);
  if (!cmdMatch) return null;

  const commandName = cmdMatch[1]!;
  const rawArgs = (cmdMatch[2] ?? "").trim();

  let cleanedArgs = rawArgs;
  for (const entry of mentionTokens) {
    const re = new RegExp(`(^|\\s)${escapeRegExp(entry.token)}(?=\\s|$)`, "g");
    cleanedArgs = cleanedArgs.replace(re, "$1");
  }
  cleanedArgs = cleanedArgs.replace(/[ \t]{2,}/g, " ").trim();

  const isAllFlag = /(?:^|\s)(?:--all|-a|all)(?=\s|$)/i.test(cleanedArgs);

  return {
    commandName,
    normalizedName: commandName.toLowerCase(),
    rawArgs,
    cleanedArgs,
    isAllFlag,
    leadingMentionAgentIds,
  };
}

export function splitCommandArgs(rawArgs: string): string[] {
  const result: string[] = [];
  const trimmed = rawArgs.trim();
  if (!trimmed) return result;

  const tokenRe = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(trimmed)) !== null) {
    if (match[1] !== undefined) {
      result.push(match[1].replace(/\\"/g, '"'));
    } else if (match[2] !== undefined) {
      result.push(match[2].replace(/\\'/g, "'"));
    } else if (match[3] !== undefined) {
      result.push(match[3]);
    }
  }
  return result;
}

export interface ExpandedSlashCommand {
  prompt: string;
  extraDirectories: string[];
  invokedSkillId?: string;
}

export function expandSlashCommandPrompt(
  command: SlashCommandDefinition,
  args: string
): ExpandedSlashCommand {
  const trimmedArgs = args.trim();

  if (command.kind === "skill") {
    const lines = [
      `[Slash Command: /${command.name} (Skill)]`,
      `请立即使用技能 **${command.name}**${command.filePath ? `（说明文件：\`${command.filePath}\`）` : ""}。`,
      "请先使用文件读取工具完整阅读对应的 `SKILL.md` 说明文件，并严格遵循其中的步骤、规范与约定完成本次任务。",
    ];
    if (trimmedArgs) {
      lines.push("", "## 任务说明", trimmedArgs);
    }
    return {
      prompt: lines.join("\n"),
      extraDirectories: command.dirPath ? [command.dirPath] : [],
      invokedSkillId: command.skillId,
    };
  }

  const template = (command.body ?? "").trim();
  const positional = splitCommandArgs(trimmedArgs);
  const hasArgumentsPlaceholder = template.includes("$ARGUMENTS");
  const hasPositionalPlaceholder = /\$[1-9]\d*\b/.test(template);

  let expanded = template;
  if (hasArgumentsPlaceholder) {
    expanded = expanded.replace(/\$ARGUMENTS/g, trimmedArgs);
  }
  if (hasPositionalPlaceholder) {
    expanded = expanded.replace(/\$([1-9]\d*)\b/g, (_full, idxStr: string) => {
      const idx = Number(idxStr) - 1;
      return positional[idx] ?? "";
    });
  }

  if (!hasArgumentsPlaceholder && !hasPositionalPlaceholder && trimmedArgs) {
    expanded = expanded ? `${expanded}\n\n## 附加参数\n${trimmedArgs}` : trimmedArgs;
  }

  const prompt = `[Slash Command: /${command.name}]\n\n${expanded || trimmedArgs}`.trim();
  return {
    prompt,
    extraDirectories: command.dirPath ? [command.dirPath] : [],
  };
}
