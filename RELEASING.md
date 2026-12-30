# Releasing to npm

For maintainers with publish rights. Contributors don't need this.

Each package has its own version; release only what changed. In publish order:

| Package | Directory |
|---|---|
| `pi-durable-inbox` (library) | `packages/durable-inbox` |
| `pi-output-store` (library) | `packages/pi-output-store` |
| `pi-agentic-team` | `packages/agentic-team` |
| `@hirak99/pi-discord-remote` | `packages/discord-remote` |
| `pi-team-console` | `packages/pi-team-console` |
| `pi-team-federation` (gateway CLI) | `packages/pi-team-federation` |
| `@hirak99/pi-agent-team` | `.` |

The core (`.`) ships the source of `agentic-team`, `pi-background-jobs`, `pi-compact-at`, `pi-watch` and `pi-worklist`, so changes there release the core. Agentic Team changes release `pi-agentic-team` as well.

For the first federation release, publish `pi-durable-inbox` 0.3.0 first.
The published 0.2.0 lacks `receiveDirect`. Raise the `^0.2.0` ranges in
federation, Agentic Team and the core to `^0.3.0` together. The federation
changelog is undated until the release is approved.

## Steps

1. From a clean, up-to-date `main`: `npm install && npm run build && npm run check`.
2. Find the commit that added the current version heading, not the last edit to the changelog. For example, for core 0.2.0 use `git log -1 -S'## 0.2.0 - ' -- CHANGELOG.md`. For libraries, use the last change to `version` in `package.json`. Review `git log <commit>..HEAD -- <directories>`.
3. Raise `version` (last digit for fixes, middle for features or breaking changes) and add `## <version> - <date>` to the changelog. After a middle digit, update dependents' `^` ranges and run `npm install`.
4. `npm pack` and try each extension tarball with `pi --no-extensions -e <installed directory>`. For federation, check the durable inbox dependency includes `receiveDirect`, then test the packaged CLI with two isolated gateways and `check` on both sides.
5. Show the maintainer the versions and entries, then commit and push once approved.
6. `npm publish -w <directory>` (`npm publish` for the core) in a real terminal; the maintainer approves in the browser. Versions can't be reused.

## Changelog entries

Say what a user would notice since the last release, not what each commit did. Upgrade actions go first. Skip internal changes. `npm publish` refuses a version with no entry; the libraries have no changelog.
