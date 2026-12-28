import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

export default defineConfig({
  root: "client",
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": path.resolve(import.meta.dirname, "shared")
    }
  },
  build: {
    outDir: "../dist-client",
    emptyOutDir: true
  },
  server: {
    proxy: {
      "/socket.io": {
        target: "http://127.0.0.1:3000",
        ws: true
      },
      "/api": "http://127.0.0.1:3000"
    }
  }
});
