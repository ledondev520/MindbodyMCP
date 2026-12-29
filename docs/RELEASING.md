# Releases

A release is a git tag `vX.Y.Z` on master, plus a GitHub release holding that version's changelog section and
the Claude Desktop extension (`.mcpb`). Nothing is published to npm, GitHub Packages or a container registry.

## Choosing the version

| Bump | When |
|---|---|
| Major | An existing setup or prompt can break: a tool, parameter or result field is removed or renamed, a parameter becomes required, or a default or startup setting changes |
| Minor | A new tool, optional parameter or result field |
| Patch | A fix that keeps the same interface |

Versions start at 3.0.0. The project's former package, `@vespo92/mindbody-mcp`, used versions up to 2.1.0.

## Cutting a release

1. In `CHANGELOG.md`, rename `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD` and add an empty `[Unreleased]` above it.
2. Set the version with `npm version X.Y.Z --no-git-tag-version`, which updates `package.json` and `package-lock.json`.
3. Run `bun run check`, commit, push master and wait for CI to pass.
4. Tag that commit and push the tag:

   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

Pushing the tag starts `.github/workflows/release.yml`. It refuses a commit that is not on master, a tag that differs
from `package.json`, or a missing changelog section. It then runs the secret scan, lint, typecheck and tests, builds
the extension and creates the GitHub release. If it fails, no release is created. Do not create the release by hand
on GitHub: that skips these checks.

Never move or reuse a tag after its release exists. Fix the problem and release the next patch version.

## Running production from a release

Keep a second clone for everyday production use, and point clients at its `scripts/mcp-launch.ts`. Development in the
main checkout then cannot change what production clients run. The launcher reads its 1Password references and
service account token from the user account, not the checkout, so the second clone needs no credentials of its own.

```bash
git clone https://github.com/ProfitMarkHK/MindbodyMCP.git MindbodyMCP-live
cd MindbodyMCP-live
git checkout vX.Y.Z
bun install --frozen-lockfile
```

**Update:** close the clients and stop any sidecar running from that clone, then:

```bash
git fetch --tags
git checkout vX.Y.Z
bun install --frozen-lockfile
```

Start the clients again. The server reports its version when a client connects. Grok Bot also keeps an old tool
list for up to 7 days: [refresh it](SETUP.md#refresh-grok-bots-tool-list-after-an-upgrade).

**Roll back:** do the same with the previous tag. Read the changelog first: a major version can need different settings.
