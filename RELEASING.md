# Releasing to npm

For maintainers with publish rights. Contributors don't need this.

## What gets published

All packages share one version number, including ones that did not change.

| Package | Source |
|---|---|
| `pi-durable-inbox` | `packages/durable-inbox` (library) |
| `pi-output-store` | `packages/pi-output-store` (library) |
| `@hirak99/pi-discord-remote` | `packages/discord-remote` |
| `pi-agentic-team` | `packages/agentic-team` |
| `@hirak99/pi-agent-team` | repository root |

The Team Console is not published yet.

## Steps

1. Start on `main`, up to date, with nothing uncommitted.
2. `npm login`
3. Pick the version: raise the last digit for fixes, the middle one for features or breaking changes.
4. `scripts/release.sh <version>`, and approve npm's browser prompts.
5. Commit, tag and push:

   ```bash
   git commit -am "chore: release <version>"
   git tag v<version>
   git push origin main v<version>
   ```

6. Check that the registry serves it (this can take a few minutes):

   ```bash
   npm view @hirak99/pi-agent-team version
   ```

To test without publishing, run `scripts/release.sh --check`.

## If publishing stops partway

Run the same command again. It skips versions the registry already has. A version that was just accepted may not be visible yet, and publishing it again fails; wait a few minutes and rerun.

A published version number cannot be reused. To fix a bad release, publish a higher one.

## Adding a package

Remove `private` from its `package.json`, add `files` and `repository`, and add its directory to `PACKAGES` in `scripts/release.sh`, after anything it depends on. Add it to the table above. A new scoped name also needs `"publishConfig": { "access": "public" }`.
