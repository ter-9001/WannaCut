import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

import path from "path";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// Drag and drop: o Tauri define TAURI_ENV_PLATFORM no `tauri dev` / `tauri build`.
// No Windows entra src/dragdrop/dragdrop.windows.ts; nos outros, dragdrop.default.ts.
// WANNACUT_DND=windows força a versão Windows (para testar no Linux).
const windowsDragDrop =
  process.env.TAURI_ENV_PLATFORM === "windows" || process.env.WANNACUT_DND === "windows";

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],
  resolve: {preserveSymlinks: true,
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "#dragdrop": path.resolve(
        __dirname,
        `./src/dragdrop/dragdrop.${windowsDragDrop ? "windows" : "default"}.ts`,
      ),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
    fs: {
      allow: [
        '.', // Permite a raiz do projeto
        'src-tauri/bin/core', // Permite especificamente sua pasta secreta
        '..'
      ]
    }
  },
}));
