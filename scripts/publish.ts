#!/usr/bin/env -S deno run --allow-all
/**
 * Publish dui-inspector to npm.
 *
 * Usage:
 *   deno run --allow-all scripts/publish.ts           # dry run
 *   deno run --allow-all scripts/publish.ts --publish  # real publish
 */

import { resolve, join } from "jsr:@std/path@^1";

const ROOT = resolve(import.meta.dirname!, "..");
const DIST = join(ROOT, "dist");

async function run(cmd: string[], cwd: string): Promise<boolean> {
  const proc = new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  });
  const result = await proc.output();
  return result.success;
}

async function main() {
  const dryRun = !Deno.args.includes("--publish");

  if (dryRun) {
    console.log("🏗️  dui-inspector publish — DRY RUN (pass --publish to actually publish)\n");
  } else {
    console.log("🚀 dui-inspector publish — LIVE PUBLISH to npm\n");
  }

  // Step 1: Build
  console.log("Step 1: Building...\n");
  const buildOk = await run(["deno", "run", "--allow-all", "scripts/build.ts"], ROOT);
  if (!buildOk) {
    console.error("❌ Build failed");
    Deno.exit(1);
  }

  // Step 2: Verify package.json exists
  console.log("\nStep 2: Verifying...\n");
  try {
    const pkgJson = JSON.parse(
      await Deno.readTextFile(join(DIST, "package.json")),
    );
    console.log(`   ✅ ${pkgJson.name}@${pkgJson.version}`);
  } catch {
    console.error("   ❌ dist/package.json missing");
    Deno.exit(1);
  }

  // Step 3: Publish (or dry-run)
  console.log(`\nStep 3: ${dryRun ? "Dry-run" : "Publishing"}...\n`);

  const args = dryRun
    ? ["npm", "publish", "--access", "public", "--dry-run"]
    : ["npm", "publish", "--access", "public"];

  const ok = await run(args, DIST);
  if (!ok) {
    console.error("❌ Publish failed");
    Deno.exit(1);
  }

  console.log(`\n✨ ${dryRun ? "Dry run" : "Publish"} complete!`);
  if (dryRun) {
    console.log("   Run with --publish to actually publish to npm.");
  }
}

main();
