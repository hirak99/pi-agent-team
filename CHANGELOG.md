# Changelog

Each package is versioned and released independently.

| Package | Release notes |
| --- | --- |
| Pi Agent Team (core) | [Below](#pi-agent-team) |
| Team Console | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/pi-team-console/CHANGELOG.md) |
| Agentic Team (standalone) | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/agentic-team/CHANGELOG.md) |
| Discord Remote | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/discord-remote/CHANGELOG.md) |

## Pi Agent Team

The core package (`@hirak99/pi-agent-team`) includes Agentic Team, Worklist, Watch, Background Jobs and Compact At.

## 0.2.0 - 2026-12-27

- Job records moved from `.pi/jobs/` in your project to `~/.pi/agent/pi-agent-team/jobs/`. Fully restart a Pi session to move its records; `/reload` keeps using the old folder. Old folders of sessions you won't start again can be deleted by hand.
- Records of jobs finished more than 30 days ago are now deleted, with their output.
- An empty `PI_TEAM_DIR` now uses the default team folder.

## 0.1.1 - 2026-12-24

- The terminal status for background jobs shows 🖥️, the same icon as Team Console.

## 0.1.0 - 2026-12-23

- First release on npm.
