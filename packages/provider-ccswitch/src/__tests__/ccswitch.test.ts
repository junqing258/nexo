import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { CcSwitchProviderReader, parseCodexConfigToml } from "../index.js";

describe("@nexo/provider-ccswitch", () => {
  it("parses Codex config.toml including features, model_provider, and base_url", () => {
    const parsed = parseCodexConfigToml(`
      # comment
      model = "gpt-6.1-sol"
      model_reasoning_effort = "high"
      model_provider = "custom"

      [features]
      multi_agent = true
      experimental_sandbox = false

      [model_providers.custom]
      base_url = "https://proxy.example.com/v1"
    `);

    expect(parsed.model).toBe("gpt-6.1-sol");
    expect(parsed.reasoningEffort).toBe("high");
    expect(parsed.modelProvider).toBe("custom");
    expect(parsed.baseUrl).toBe("https://proxy.example.com/v1");
    expect(parsed.features).toEqual({ multi_agent: true, experimental_sandbox: false });
  });

  it("gracefully handles missing cc-switch.db", () => {
    const reader = new CcSwitchProviderReader(path.join(os.tmpdir(), "non-existent-cc-switch.db"));
    expect(reader.isAvailable()).toBe(false);
    expect(reader.getStatus()).toMatchObject({ available: false, providers: [] });
    expect(reader.resolveCredentials("claude", "cc-switch:active")).toBeNull();
  });

  it("reads claude/codex providers read-only and never leaks secrets in ProviderProfile", () => {
    const tmpDb = path.join(os.tmpdir(), `cc-switch-unit-${Date.now()}.db`);
    const raw = new DatabaseSync(tmpDb);
    raw.exec(`
      CREATE TABLE providers (
        id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL,
        settings_config TEXT NOT NULL, category TEXT, sort_index INTEGER,
        icon TEXT, icon_color TEXT, is_current BOOLEAN NOT NULL DEFAULT 0,
        PRIMARY KEY (id, app_type)
      );
    `);
    raw
      .prepare("INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "volc",
        "claude",
        "火山 Coding Plan",
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "secret-volc-token",
            ANTHROPIC_BASE_URL: "https://ark.cn-beijing.volces.com/api/anthropic",
            ANTHROPIC_MODEL: "ark-code-latest",
            CLAUDE_CODE_SUBAGENT_MODEL: "ark-mini",
          },
        }),
        "cn_official",
        1,
        1
      );
    raw
      .prepare("INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "kimi",
        "claude",
        "Kimi For Coding",
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "secret-kimi-token",
            ANTHROPIC_BASE_URL: "https://api.kimi.com/coding/",
            ANTHROPIC_MODEL: "kimi-k2",
          },
        }),
        "cn_official",
        2,
        0
      );
    raw
      .prepare("INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(
        "tr",
        "codex",
        "tokenrouter",
        JSON.stringify({
          auth: { OPENAI_API_KEY: "secret-codex-key" },
          config: 'model = "gpt-6.1-sol"\n[features]\nmulti_agent = true\nmodel_provider = "custom"\n[model_providers.custom]\nbase_url = "https://tr.example/v1"',
        }),
        null,
        1,
        1
      );
    raw.close();

    try {
      const reader = new CcSwitchProviderReader(tmpDb);
      const status = reader.getStatus();
      expect(status.available).toBe(true);
      expect(status.providers).toHaveLength(3);

      // Ensure no raw secrets leak in ProviderProfile JSON
      const serializedProfiles = JSON.stringify(status.providers);
      expect(serializedProfiles).not.toContain("secret-volc-token");
      expect(serializedProfiles).not.toContain("secret-kimi-token");
      expect(serializedProfiles).not.toContain("secret-codex-key");

      // Active vs pinned vs manual resolution
      const activeClaude = reader.resolveCredentials("claude", "cc-switch:active");
      expect(activeClaude?.providerName).toBe("火山 Coding Plan");
      expect(activeClaude?.env?.CLAUDE_CODE_SUBAGENT_MODEL).toBe("ark-mini");

      const pinnedKimi = reader.resolveCredentials("claude", "cc-switch:kimi");
      expect(pinnedKimi?.providerName).toBe("Kimi For Coding");
      expect(pinnedKimi?.apiKey).toBe("secret-kimi-token");

      const activeCodex = reader.resolveCredentials("codex", null);
      expect(activeCodex?.providerName).toBe("tokenrouter");
      expect(activeCodex?.apiKey).toBe("secret-codex-key");
      expect(activeCodex?.codexConfig?.features).toEqual({ multi_agent: true });

      expect(reader.resolveCredentials("claude", "nexo:manual")).toBeNull();
    } finally {
      fs.rmSync(tmpDb, { force: true });
    }
  });
});
