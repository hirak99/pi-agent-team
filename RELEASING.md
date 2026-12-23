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

`scripts/release.sh` is optional. To release without it, follow the [manual checklist](#without-the-script).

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

## Without the script

Do steps 1–3 above, then:

1. Set `version` to the new number in the `package.json` of every package in the table.
2. Set the dependencies between those packages to the same number. Leave `"*"` ranges as they are.
3. `npm install && npm run build && npm run check`
4. `npm pack` each package, install the tarballs together into an empty directory, and load each Pi extension package with `pi --no-extensions -e <directory>/node_modules/<name>`, using a temporary `PI_CODING_AGENT_DIR` and `PI_TEAM_DIR`.
5. Publish in the table's order, top to bottom: `npm publish -w <source directory>`, and plain `npm publish` for the root.

Then do steps 5 and 6 above.

## If publishing stops partway

Run the same command again. The script skips versions the registry already has; by hand, resume at the first package not yet published. A version that was just accepted may not be visible yet, and publishing it again fails; wait a few minutes and rerun.

A published version number cannot be reused. To fix a bad release, publish a higher one.

## Adding a package

Remove `private` from its `package.json`, add `files` and `repository`, and add its directory to `PACKAGES` in `scripts/release.sh`, after anything it depends on. Add it to the table above. A new scoped name also needs `"publishConfig": { "access": "public" }`.
