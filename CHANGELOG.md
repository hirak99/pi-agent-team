# Changelog

Core package (`@hirak99/pi-agent-team`): Agentic Team, Worklist, Watch, Background Jobs and Compact At.

## 0.2.0 - 2026-12-27

- Job records moved from `.pi/jobs/` in your project to `~/.pi/agent/pi-agent-team/jobs/`. Fully restart a Pi session to move its records; `/reload` keeps using the old folder. Old folders of sessions you won't start again can be deleted by hand.
- Records of jobs finished more than 30 days ago are now deleted, with their output.
- An empty `PI_TEAM_DIR` now uses the default team folder.

## 0.1.1 - 2026-12-24

- The terminal status for background jobs shows 🖥️, the same icon as Team Console.

## 0.1.0 - 2026-12-23

- First release on npm.
