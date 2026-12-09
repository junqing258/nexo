import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(desktopDir, "out/test");

await build({
  root: desktopDir,
  logLevel: "error",
  ssr: {
    noExternal: [
      "@nexo/shared",
      "@nexo/runtime-core",
      "@nexo/runtime-codex",
      "@nexo/runtime-claude",
      "@nexo/mcp-nexo",
      "@nexo/provider-ccswitch",
      "@nexo/storage-sqlite",
      "@nexo/workspace-git",
    ],
  },
  build: {
    ssr: path.join(desktopDir, "src/engine/__tests__/agent-manager.test.ts"),
    outDir,
    emptyOutDir: true,
    target: "node22",
    rollupOptions: {
      external: [
        /^node:/,
        "electron",
        "@openai/codex-sdk",
        "@anthropic-ai/claude-agent-sdk",
      ],
      output: {
        format: "esm",
        entryFileNames: "agent-manager.test.mjs",
      },
    },
  },
});

const result = spawnSync(process.execPath, ["--test", path.join(outDir, "agent-manager.test.mjs")], {
  stdio: "inherit",
  env: {
    ...process.env,
    NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost"].filter(Boolean).join(","),
    no_proxy: [process.env.no_proxy, "127.0.0.1", "localhost"].filter(Boolean).join(","),
  },
});
process.exit(result.status ?? 1);
