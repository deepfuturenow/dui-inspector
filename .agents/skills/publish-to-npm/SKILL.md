---
name: publish-to-npm
description: Publish a new dui-inspector release to npm. Bumps version, builds, verifies, and publishes to the @deepfuture npm org. Use when the user says "push a new release to npm", "publish a new release", "publish to npm", "release a new version", "bump and publish", or "npm publish".
---

# Publish dui-inspector to npm

Publish `@deepfuture/dui-inspector` to npm.

This is a single-package repo. The version source of truth is `deno.json`.

## Prerequisites

- npm login to the `@deepfuture` org (run `npm whoami` to verify)
- All changes committed (the version bump itself will be committed at the end)

## Steps

All commands run from the **repo root**.

### 1. Check for uncommitted changes

```bash
git status --short
```

If there are uncommitted changes, stop and ask the user whether to commit or stash them first. A release should always start from a clean working tree.

### 2. Read the current version

```bash
grep '"version"' deno.json
```

Tell the user the current version and ask what the new version should be. Offer three options:

- **patch** (e.g. 0.0.22 → 0.0.23) — bug fixes, safe changes
- **minor** (e.g. 0.0.22 → 0.1.0) — new features, non-breaking
- **major** (e.g. 0.0.22 → 1.0.0) — breaking changes

Wait for the user to confirm before proceeding.

### 3. Bump version

Edit `deno.json` directly — update the `"version"` field to the new version. This is a single-package repo with no version script.

### 4. Build

```bash
deno task build
```

Verify the output shows `dist/` with `.js` and `.d.ts` files, and `dist/package.json` with the correct version.

If the build fails, stop and fix the issue before continuing.

### 5. Dry-run publish

```bash
deno task publish:dry
```

Check that:
- The package shows the correct new version
- No errors (ignore the `repository.url` normalization warning)

### 6. Publish for real

```bash
deno task publish:live
```

This runs `npm publish --access public` from `dist/`.

### 7. Commit and tag

```bash
git add -A
git commit -m "chore: release vX.Y.Z"
git tag vX.Y.Z
```

Replace `X.Y.Z` with the actual version number.

### 8. Update downstream consumers

After publishing, the `dui` repo's root `deno.json` may need its import mappings updated to reference the new version:

```json
"@deepfuture/dui-inspector": "npm:@deepfuture/dui-inspector@^X.Y.Z",
"@dui/inspector": "npm:@deepfuture/dui-inspector@^X.Y.Z",
```

Remind the user to update this if the version had breaking changes.

### 9. Summary

Tell the user:
- The version that was published
- The package name with the new version (`@deepfuture/dui-inspector@X.Y.Z`)
- Remind them to `git push && git push --tags` if they want to push to the remote
