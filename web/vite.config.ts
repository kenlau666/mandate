import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// The API is the backend's (see ../backend); in development Vite forwards
// /api there, so the session cookie stays same-origin.
const backend = process.env.BRAWL_BACKEND_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "process"], globals: { Buffer: true, process: true } })],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // A remote backend (BRAWL_BACKEND_URL=https://…) routes by its own host name.
      "/api": { target: backend, changeOrigin: backend.startsWith("https://") },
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
  // strictRequires: some CommonJS dependencies (the CBOR library under Mesh)
  // import each other in a cycle; this keeps Node's lazy require order, which
  // the default hoisting breaks ("Class extends value undefined").
  build: { target: "es2022", chunkSizeWarningLimit: 8000, commonjsOptions: { strictRequires: true, transformMixedEsModules: true } },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
});
