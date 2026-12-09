import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CcSwitchStatus, ProviderProfile, RuntimeKind } from "@nexo/shared";

export interface ResolvedProviderCredentials {
  source: "cc-switch" | "manual";
  providerId: string;
  providerName: string;
  runtime: RuntimeKind;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  env?: Record<string, string>;
  codexConfig?: Record<string, unknown>;
}

interface RawProviderRow {
  id: string;
  app_type: string;
  name: string;
  settings_config: string;
  category: string | null;
  icon: string | null;
  icon_color: string | null;
  is_current: number;
}

interface ParsedCodexToml {
  model?: string;
  modelProvider?: string;
  reasoningEffort?: string;
  baseUrl?: string;
  features: Record<string, boolean>;
}

/**
 * Lightweight parser for Codex config.toml snippets stored inside CC Switch.
 */
export function parseCodexConfigToml(toml: string): ParsedCodexToml {
  const result: ParsedCodexToml = { features: {} };
  let currentSection = "";

  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim();
      continue;
    }

    if (currentSection === "features") {
      const boolMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(true|false)\b/);
      if (boolMatch) {
        result.features[boolMatch[1]!] = boolMatch[2] === "true";
      }
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*"([^"]*)"/);
    if (!kvMatch) continue;
    const key = kvMatch[1]!;
    const val = kvMatch[2]!;

    if (!currentSection) {
      if (key === "model") result.model = val;
      else if (key === "model_provider") result.modelProvider = val;
      else if (key === "model_reasoning_effort") result.reasoningEffort = val;
      else if (key === "base_url" && !result.baseUrl) result.baseUrl = val;
    } else if (currentSection.startsWith("model_providers.")) {
      const providerKey = currentSection.slice("model_providers.".length);
      if (key === "base_url" && (!result.modelProvider || providerKey === result.modelProvider || !result.baseUrl)) {
        result.baseUrl = val;
      }
    }
  }

  return result;
}

function parseProviderRow(row: RawProviderRow): {
  profile: ProviderProfile;
  credentials: ResolvedProviderCredentials;
} {
  const runtime: RuntimeKind = row.app_type === "codex" ? "codex" : "claude";
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(row.settings_config) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  const fullId = `cc-switch:${row.id}`;

  if (runtime === "claude") {
    const envRaw = (parsed.env && typeof parsed.env === "object" ? parsed.env : {}) as Record<string, unknown>;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(envRaw)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        env[k] = String(v);
      }
    }

    const apiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || undefined;
    const baseUrl = env.ANTHROPIC_BASE_URL || undefined;
    const model =
      env.ANTHROPIC_MODEL ||
      env.ANTHROPIC_DEFAULT_SONNET_MODEL ||
      env.ANTHROPIC_DEFAULT_OPUS_MODEL ||
      undefined;

    return {
      profile: {
        id: fullId,
        rawId: row.id,
        source: "cc-switch",
        runtime: "claude",
        name: row.name,
        category: row.category,
        isCurrent: Boolean(row.is_current),
        baseUrl: baseUrl ?? null,
        defaultModel: model ?? null,
        hasCredentials: Boolean(apiKey),
      },
      credentials: {
        source: "cc-switch",
        providerId: fullId,
        providerName: row.name,
        runtime: "claude",
        apiKey,
        baseUrl,
        model,
        env,
      },
    };
  }

  // Codex provider
  const auth = (parsed.auth && typeof parsed.auth === "object" ? parsed.auth : {}) as Record<string, unknown>;
  const apiKey = typeof auth.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY.trim() ? auth.OPENAI_API_KEY : undefined;
  const hasOAuth = Boolean(auth.tokens || auth.auth_mode === "chatgpt" || auth.auth_mode === "oauth");
  const configToml = typeof parsed.config === "string" ? parsed.config : "";
  const tomlParsed = parseCodexConfigToml(configToml);

  const codexConfig: Record<string, unknown> = {};
  if (tomlParsed.reasoningEffort) {
    codexConfig.model_reasoning_effort = tomlParsed.reasoningEffort;
  }
  if (Object.keys(tomlParsed.features).length > 0) {
    codexConfig.features = { ...tomlParsed.features };
  }
  if (tomlParsed.modelProvider && tomlParsed.baseUrl) {
    codexConfig.model_provider = tomlParsed.modelProvider;
    codexConfig.model_providers = {
      [tomlParsed.modelProvider]: {
        name: row.name,
        base_url: tomlParsed.baseUrl,
      },
    };
  }

  return {
    profile: {
      id: fullId,
      rawId: row.id,
      source: "cc-switch",
      runtime: "codex",
      name: row.name,
      category: row.category,
      isCurrent: Boolean(row.is_current),
      baseUrl: tomlParsed.baseUrl ?? null,
      defaultModel: tomlParsed.model ?? null,
      hasCredentials: Boolean(apiKey || hasOAuth),
    },
    credentials: {
      source: "cc-switch",
      providerId: fullId,
      providerName: row.name,
      runtime: "codex",
      apiKey,
      baseUrl: tomlParsed.baseUrl,
      model: tomlParsed.model,
      codexConfig: Object.keys(codexConfig).length > 0 ? codexConfig : undefined,
    },
  };
}

/**
 * Strictly read-only reader for ~/.cc-switch/cc-switch.db.
 * Opens and closes per query so it never holds a lock on CC Switch's SQLite WAL file.
 */
export class CcSwitchProviderReader {
  private readonly dbPath: string;

  constructor(dbPath?: string) {
    this.dbPath = dbPath ?? path.join(os.homedir(), ".cc-switch", "cc-switch.db");
  }

  getDbPath(): string {
    return this.dbPath;
  }

  isAvailable(): boolean {
    return fs.existsSync(this.dbPath);
  }

  getStatus(): CcSwitchStatus {
    if (!this.isAvailable()) {
      return {
        available: false,
        dbPath: this.dbPath,
        providers: [],
      };
    }

    try {
      const providers = this.listProviders();
      return {
        available: true,
        dbPath: this.dbPath,
        providers,
      };
    } catch (err) {
      return {
        available: false,
        dbPath: this.dbPath,
        providers: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  listProviders(runtime?: RuntimeKind): ProviderProfile[] {
    if (!this.isAvailable()) return [];
    const rows = this.queryRows(runtime);
    return rows.map((r) => parseProviderRow(r).profile);
  }

  resolveCredentials(runtime: RuntimeKind, providerRef: string | null): ResolvedProviderCredentials | null {
    if (!this.isAvailable()) return null;
    if (providerRef === "nexo:manual") return null;

    const rows = this.queryRows(runtime);
    if (rows.length === 0) return null;

    let targetRow: RawProviderRow | undefined;
    if (!providerRef || providerRef === "cc-switch:active") {
      targetRow = rows.find((r) => Boolean(r.is_current)) ?? rows[0];
    } else if (providerRef.startsWith("cc-switch:")) {
      const rawId = providerRef.slice("cc-switch:".length);
      targetRow = rows.find((r) => r.id === rawId);
    } else {
      targetRow = rows.find((r) => r.id === providerRef);
    }

    return targetRow ? parseProviderRow(targetRow).credentials : null;
  }

  private queryRows(runtime?: RuntimeKind): RawProviderRow[] {
    const db = new DatabaseSync(this.dbPath, { readOnly: true });
    try {
      if (runtime) {
        return db
          .prepare(
            `SELECT id, app_type, name, settings_config, category, icon, icon_color, is_current
             FROM providers
             WHERE app_type = ?
             ORDER BY is_current DESC, sort_index ASC, name ASC`
          )
          .all(runtime) as unknown as RawProviderRow[];
      }
      return db
        .prepare(
          `SELECT id, app_type, name, settings_config, category, icon, icon_color, is_current
           FROM providers
           WHERE app_type IN ('claude', 'codex')
           ORDER BY app_type ASC, is_current DESC, sort_index ASC, name ASC`
        )
        .all() as unknown as RawProviderRow[];
    } finally {
      db.close();
    }
  }
}
