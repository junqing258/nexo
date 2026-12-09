import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          "@nexo/shared",
          "@nexo/runtime-core",
          "@nexo/runtime-codex",
          "@nexo/runtime-claude",
          "@nexo/mcp-nexo",
          "@nexo/provider-ccswitch",
          "@nexo/storage-sqlite",
          "@nexo/workspace-git",
        ],
      }),
    ],
    build: {
      rollupOptions: {
        external: ["node:sqlite", "@openai/codex-sdk", "@anthropic-ai/claude-agent-sdk", "sherpa-onnx-node"],
      },
    },
  },
  preload: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ["@nexo/shared"],
      }),
    ],
    build: {
      rollupOptions: {
        output: {
          format: "cjs",
          entryFileNames: "index.cjs",
        },
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src/renderer"),
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
