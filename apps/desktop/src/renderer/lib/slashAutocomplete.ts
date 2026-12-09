import type { SlashCommandDefinition } from "@nexo/shared";

export interface ActiveSlashQuery {
  start: number;
  end: number;
  query: string;
}

const LEADING_SLASH_RE = /^(\s*)\/([a-zA-Z0-9:_-]*)$/;
const AFTER_MENTION_SLASH_RE = /^(\s*(?:@[^\s/]+\s+)+)\/([a-zA-Z0-9:_-]*)$/;

/**
 * Detects whether the caret is currently positioned inside an active `/command` token,
 * supporting both `/cmd` at the beginning and `@Agent /cmd` after leading mentions.
 */
export function extractActiveSlashQuery(
  draft: string,
  cursorPos: number = draft.length
): ActiveSlashQuery | null {
  const beforeCursor = draft.slice(0, cursorPos);
  if (!beforeCursor) return null;

  const leadingMatch = LEADING_SLASH_RE.exec(beforeCursor);
  if (leadingMatch) {
    const start = leadingMatch[1]!.length;
    return { start, end: cursorPos, query: leadingMatch[2] ?? "" };
  }

  const afterMentionMatch = AFTER_MENTION_SLASH_RE.exec(beforeCursor);
  if (afterMentionMatch) {
    const start = afterMentionMatch[1]!.length;
    return { start, end: cursorPos, query: afterMentionMatch[2] ?? "" };
  }

  return null;
}

export function filterSlashCommands(
  commands: SlashCommandDefinition[],
  query: string
): SlashCommandDefinition[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return commands;

  const prefixMatches: SlashCommandDefinition[] = [];
  const nameContainsMatches: SlashCommandDefinition[] = [];
  const descMatches: SlashCommandDefinition[] = [];

  for (const cmd of commands) {
    const nameLower = cmd.name.toLowerCase();
    const descLower = cmd.description.toLowerCase();
    if (nameLower.startsWith(normalized)) {
      prefixMatches.push(cmd);
    } else if (nameLower.includes(normalized)) {
      nameContainsMatches.push(cmd);
    } else if (descLower.includes(normalized)) {
      descMatches.push(cmd);
    }
  }

  return [...prefixMatches, ...nameContainsMatches, ...descMatches];
}

export function applySlashCommandCompletion(
  draft: string,
  range: { start: number; end: number } | null,
  command: SlashCommandDefinition
): { nextDraft: string; nextCursor: number } {
  const insertion = `/${command.name} `;

  if (!range) {
    const trimmed = draft.trimStart();
    if (!trimmed) {
      return { nextDraft: insertion, nextCursor: insertion.length };
    }
    const prefix = draft.endsWith(" ") ? draft : `${draft} `;
    const nextDraft = `${prefix}${insertion}`;
    return { nextDraft, nextCursor: nextDraft.length };
  }

  const before = draft.slice(0, range.start);
  const after = draft.slice(range.end);
  const trimmedAfter = after.startsWith(" ") ? after.slice(1) : after;
  const nextDraft = `${before}${insertion}${trimmedAfter}`;
  return { nextDraft, nextCursor: before.length + insertion.length };
}
