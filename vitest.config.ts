import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // tsconfig keeps jsx "preserve" for Next; tests that import .tsx (the link-card route) need it compiled here.
  oxc: { jsx: { runtime: "automatic", importSource: "react" } },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
