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
          "@nexo/storage-sqlite",
          "@nexo/workspace-git",
        ],
      }),
    ],
    build: {
      rollupOptions: {
        external: ["node:sqlite"],
      },
    },
  },
  preload: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ["@nexo/shared"],
      }),
    ],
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
