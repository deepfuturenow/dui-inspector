#!/usr/bin/env -S deno run --allow-all
/**
 * Build script — compiles dui-inspector to npm-publishable JS + .d.ts.
 *
 * Following Lit's publishing guidance:
 * - Compile TypeScript → JavaScript + declaration files
 * - Don't bundle (let consumer bundlers deduplicate Lit)
 * - Don't minify (consumer bundlers handle this)
 * - Preserve module structure
 *
 * Uses tsc for compilation.
 *
 * Output: dist/
 */

import { resolve, join, relative } from "jsr:@std/path@^1";
import { ensureDir, exists } from "jsr:@std/fs@^1";

const ROOT = resolve(import.meta.dirname!, "..");
const DIST = join(ROOT, "dist");

/** Read version from deno.json */
async function getVersion(): Promise<string> {
  const json = JSON.parse(
    await Deno.readTextFile(join(ROOT, "deno.json")),
  );
  return json.version ?? "0.1.0";
}

/** Read the exports map from deno.json */
function getExportsMap(): Record<string, string> {
  const json = JSON.parse(
    Deno.readTextFileSync(join(ROOT, "deno.json")),
  );
  return json.exports ?? {};
}

/** Build the "exports" field for package.json */
function buildExportsMap(): Record<string, { import: string; types: string } | string> {
  const denoExports = getExportsMap();
  const exports: Record<string, { import: string; types: string } | string> = {};

  for (const [key, value] of Object.entries(denoExports)) {
    const jsPath = value
      .replace(/^\.\/src\//, "./")
      .replace(/\.ts$/, ".js");
    const dtsPath = jsPath.replace(/\.js$/, ".d.ts");
    exports[key] = { import: jsPath, types: dtsPath };
  }

  return exports;
}

/** Walk directory recursively, yielding file paths */
async function* walkDir(dir: string): AsyncGenerator<string> {
  for await (const entry of Deno.readDir(dir)) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory) {
      yield* walkDir(fullPath);
    } else {
      yield fullPath;
    }
  }
}

/** Fix .ts extensions in import/export statements → .js */
async function fixExtensionsInDir(dir: string): Promise<void> {
  for await (const entry of Deno.readDir(dir)) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory) {
      await fixExtensionsInDir(fullPath);
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".d.ts")) {
      let content = await Deno.readTextFile(fullPath);
      const fixed = content.replace(
        /((?:from|import)\s+["'])(\.\.?\/[^"']*?)\.ts(["'])/g,
        "$1$2.js$3",
      );
      if (fixed !== content) {
        await Deno.writeTextFile(fullPath, fixed);
      }
    }
  }
}

async function main() {
  console.log("🔨 dui-inspector build — compiling for npm\n");

  // Clean dist
  try {
    await Deno.remove(DIST, { recursive: true });
  } catch { /* doesn't exist */ }
  await ensureDir(DIST);

  const version = await getVersion();
  console.log(`📋 Version: ${version}`);

  const srcRoot = join(ROOT, "src");

  // Create a tsconfig for this build
  const tsconfig = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      declaration: true,
      declarationMap: false,
      sourceMap: false,
      outDir: DIST,
      rootDir: srcRoot,
      lib: ["DOM", "DOM.Iterable", "ES2022"],
      skipLibCheck: true,
      strict: false,
      noEmit: false,
      noEmitOnError: false,
    },
    include: [srcRoot + "/**/*.ts"],
    exclude: [srcRoot + "/**/*.test.ts"],
  };

  const tsconfigPath = join(DIST, "_tsconfig.build.json");
  await Deno.writeTextFile(tsconfigPath, JSON.stringify(tsconfig, null, 2));

  // Run tsc
  console.log("   Compiling with tsc...");
  const tscCmd = new Deno.Command("npx", {
    args: ["tsc", "--project", tsconfigPath],
    cwd: ROOT,
    stdout: "piped",
    stderr: "piped",
  });
  const tscResult = await tscCmd.output();
  const stderr = new TextDecoder().decode(tscResult.stderr);
  const stdout = new TextDecoder().decode(tscResult.stdout);

  if (!tscResult.success) {
    const output = (stdout + stderr).trim();
    const lines = output.split("\n");
    const serious = lines.filter(l =>
      l.includes("error TS") &&
      !l.includes("TS5097") &&
      !l.includes("TS6059") &&
      !l.includes("TS2304") &&
      !l.includes("TS2307") &&
      !l.includes("TS2823")
    );
    if (serious.length > 0) {
      console.warn(`   ⚠️  tsc errors (${serious.length}):\n${serious.slice(0, 5).join("\n")}`);
    }
  }

  // Clean up tsconfig
  await Deno.remove(tsconfigPath);

  // Fix .ts extension imports → .js
  await fixExtensionsInDir(DIST);
  console.log("   Fixed import extensions");

  // Generate package.json
  const packageJson = {
    name: "@deepfuture/dui-inspector",
    version,
    description:
      "Runtime introspection for web component design systems built on dui-primitives. Inspect properties, tokens, slots, parts, style layers, and events. Mutate state live. Export changesets. Works headlessly for AI agent integration.",
    type: "module",
    license: "MIT",
    repository: {
      type: "git",
      url: "https://github.com/deepfuturenow/dui-inspector.git",
    },
    exports: buildExportsMap(),
    files: ["**/*.js", "**/*.d.ts", "README.md"],
    dependencies: {
      lit: "^3.3.2",
    },
    keywords: [
      "web-components",
      "lit",
      "inspector",
      "introspection",
      "dui",
      "dui-primitives",
      "devtools",
      "ai-agent",
    ],
  };

  await Deno.writeTextFile(
    join(DIST, "package.json"),
    JSON.stringify(packageJson, null, 2) + "\n",
  );

  // Copy README
  const readmePath = join(ROOT, "README.md");
  if (await exists(readmePath)) {
    await Deno.copyFile(readmePath, join(DIST, "README.md"));
  }

  // Count output files
  let jsCount = 0, dtsCount = 0;
  for await (const entry of walkDir(DIST)) {
    if (entry.endsWith(".js")) jsCount++;
    if (entry.endsWith(".d.ts")) dtsCount++;
  }

  console.log(`\n✅ @deepfuture/dui-inspector@${version} → dist/ (${jsCount} .js, ${dtsCount} .d.ts)`);
}

main();
