# Releasing to npm

For maintainers with publish rights. Contributors don't need this.

Each package has its own version. Publish only what changed, in this order:

| Package | Directory |
|---|---|
| `pi-durable-inbox` | `packages/durable-inbox` (library) |
| `pi-output-store` | `packages/pi-output-store` (library) |
| `pi-agentic-team` | `packages/agentic-team` |
| `@hirak99/pi-discord-remote` | `packages/discord-remote` |
| `pi-team-console` | `packages/pi-team-console` |
| `@hirak99/pi-agent-team` | `.` |

`@hirak99/pi-agent-team` ships the source of Agentic Team, Background Jobs, Compact At, Watch and Worklist, so a change to any of them means releasing it. A change to Agentic Team also means releasing `pi-agentic-team`, which the Console uses.

1. On an up-to-date, clean `main`, run `npm install && npm run build && npm run check`.
2. Raise `version` in each changed package: the last digit for fixes, the middle one for features or breaking changes.
3. After raising a middle digit, update the range in the packages that depend on it (`^0.1.0` accepts only 0.1.x). Run `npm install` and commit.
4. `npm pack` the changed packages and try the tarballs in an empty directory with `pi --no-extensions -e <directory>/node_modules/<name>`.
5. In a real terminal, `npm publish -w <directory>` (plain `npm publish` for `.`), and approve in the browser. A published version number cannot be reused.
6. Push, then check with `npm view <name> version`.
