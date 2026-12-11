import { rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { build } from "esbuild";

const outDir = resolve("lib");
await rm(outDir, { recursive: true, force: true });

await build({
  entryPoints: [
    "src/index.ts",
    "src/types.ts",
    "src/store.ts",
    "src/sync.ts",
    "src/policy.ts",
    "src/preset.ts",
    "src/openshell.ts",
    "src/host-types.ts",
  ],
  outdir: outDir,
  outbase: "src",
  bundle: false,
  format: "esm",
  platform: "node",
  target: "node22",
});

await build({
  entryPoints: ["src/client.ts"],
  outfile: join(outDir, "client.js"),
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  external: [
    "react",
    "react-dom",
    "react/jsx-runtime",
    "react-dom/client",
    "@deepseek-ai/dsh-client-ui-primitives",
  ],
  minify: true,
  define: { "process.env.NODE_ENV": "\"production\"" },
  banner: {
    js: "window.__ModuleLoader__.load({ id: \"dsh-openshell-agents\", factory: (require) => {\nvar module = { exports: {} };\nvar exports = module.exports;",
  },
  footer: {
    js: "return module.exports;\n} });",
  },
});

console.log("[dsh-openshell-agents] Built host ESM and client bundle into lib/");
