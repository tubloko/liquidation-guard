import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: [
      // The app reads the open core from its source (same mapping as tsconfig "paths"); the npm package ships dist/.
      { find: /^@kroklabs\/core\/(.*)$/, replacement: fileURLToPath(new URL("./packages/core/src/$1", import.meta.url)) },
      { find: "@", replacement: fileURLToPath(new URL(".", import.meta.url)) },
    ],
  },
  // tsconfig keeps jsx "preserve" for Next; tests that import .tsx (the link-card route) need it compiled here.
  oxc: { jsx: { runtime: "automatic", importSource: "react" } },
  // packages/core/test also runs on its own (cd packages/core && npx vitest run).
  test: { include: ["test/**/*.test.ts", "packages/core/test/**/*.test.ts"], environment: "node" },
});
