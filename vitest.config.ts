import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = __dirname;

export default defineConfig({
  resolve: {
    alias: {
      "@nexo/shared": path.resolve(rootDir, "packages/shared/src/index.ts"),
      "@nexo/runtime-core": path.resolve(rootDir, "packages/runtime-core/src/index.ts"),
      "@nexo/runtime-codex": path.resolve(rootDir, "packages/runtime-codex/src/index.ts"),
      "@nexo/runtime-claude": path.resolve(rootDir, "packages/runtime-claude/src/index.ts"),
      "@nexo/mcp-nexo": path.resolve(rootDir, "packages/mcp-nexo/src/index.ts"),
      "@nexo/provider-ccswitch": path.resolve(rootDir, "packages/provider-ccswitch/src/index.ts"),
      "@nexo/storage-sqlite": path.resolve(rootDir, "packages/storage-sqlite/src/index.ts"),
      "@nexo/workspace-git": path.resolve(rootDir, "packages/workspace-git/src/index.ts"),
      "@": path.resolve(rootDir, "apps/desktop/src/renderer"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    include: [
      "packages/*/src/**/*.test.ts",
      "apps/*/src/**/*.test.ts",
    ],
    testTimeout: 20_000,
    hookTimeout: 15_000,
    reporters: ["verbose"],
  },
});
