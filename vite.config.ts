import { defineConfig } from "vite";

// Tauri expects a fixed dev port and does not want Vite to clear Rust logs.
export default defineConfig({
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    // xterm.js plus its addons is a single ~530 kB chunk; gzip is about 136 kB.
    chunkSizeWarningLimit: 1500,
  },
});
