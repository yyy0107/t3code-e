import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/admin/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../public/admin",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5179,
    proxy: {
      "/admin/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false,
      },
      "/v1": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false,
      },
      "/releases": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false,
      },
      "/health": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false,
      },
    },
  },
});
