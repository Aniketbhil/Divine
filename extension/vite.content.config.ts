import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  publicDir: false,
  build: {
    outDir: mode === "e2e" ? "dist-e2e" : "dist",
    emptyOutDir: false,
    lib: {
      entry: "src/content/index.ts",
      formats: ["iife"],
      name: "DivineContent",
      fileName: () => "content.js",
    },
  },
}));
