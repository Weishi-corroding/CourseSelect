import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("./", import.meta.url));
export default defineConfig({
  root,
  plugins: [
    {
      name: "workbench-build-marker",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "workbench.json",
          source: JSON.stringify({ architecture: "http", version: 1 }),
        });
      },
    },
  ],
  resolve: {
    alias: {
      react: resolve(root, "node_modules/react"),
      "react-dom": resolve(root, "node_modules/react-dom"),
    },
  },
  server: {
    host: "127.0.0.1",
    fs: {
      strict: true,
      allow: [
        resolve(root, "index.html"),
        resolve(root, "src"),
        resolve(root, "shared"),
        resolve(root, "node_modules"),
        resolve(root, "../typescript/src"),
        resolve(root, "../typescript/node_modules"),
      ],
      deny: [
        "**/.runtime/**",
        "**/server/**",
        "**/*.vault",
        "**/*.key",
        "**/accounts.json",
        "**/cookies.json",
        "**/courses_full.json",
        "**/settings.json",
      ],
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
