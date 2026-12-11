import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The API is the backend's (see ../backend); in development Vite forwards
// /api there, so the session cookie stays same-origin.
const backend = process.env.MANDATE_BACKEND_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "process"], globals: { Buffer: true, process: true } })],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: backend, changeOrigin: false },
      // Only used when VITE_KOIOS_URL points here (see src/owner.ts).
      "/koios": {
        target: "https://preprod.koios.rest",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/koios/, ""),
        configure: (proxy) => proxy.on("proxyReq", (req) => req.removeHeader("authorization")),
      },
    },
  },
  preview: { port: 5173, proxy: { "/api": { target: backend } } },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
});
