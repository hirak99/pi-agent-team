# Changelog

Each package is versioned and released independently.

| Package | Release notes |
| --- | --- |
| Pi Agent Team (core) | [Below](#pi-agent-team) |
| Team Console | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/pi-team-console/CHANGELOG.md) |
| Agentic Team (standalone) | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/agentic-team/CHANGELOG.md) |
| Team Federation | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/pi-team-federation/CHANGELOG.md) |
| Discord Remote | [Changelog](https://github.com/hirak99/pi-agent-team/blob/main/packages/discord-remote/CHANGELOG.md) |

## Pi Agent Team

The core package (`@hirak99/pi-agent-team`) includes Agentic Team, Worklist, Watch, Background Jobs and Compact At.

## Unreleased

- An agent that starts with a large backlog gets only the newest 50 team messages and 50 task updates, with a note about the older ones and a warning if they have waited a while.
- Agents are told to assign a task with a timer, instead of sending a message, when they need something back, and to use `blockedBy` to hear when someone else's task is done.
- A task whose prerequisite was cancelled is reminded again, and the reminder names the cancelled task.
- Team Console can show each task's reminder.
- You can set the default task reminder for your machine with `defaultTimer` in `~/.pi/agent/pi-worklist/config.json`.
- Blocked tasks no longer send reminders. The countdown restarts when they unblock.
- Reminders now suggest a longer timer for tasks that are waiting on something.

## 0.4.0 - 2026-12-31

- After updating, run `/reload` in each idle Pi session.
- New tasks remind their assignee every seven days while open. Set `timer` to change the interval, or `null` to turn it off. Existing tasks get no reminders unless you set one. ETAs and deadlines go in the description.
- Agents can message teams on other machines through [Pi Team Federation](https://github.com/hirak99/pi-agent-team/blob/main/packages/pi-team-federation/README.md), installed separately. `team_list_machines` shows the connected machines.
- A damaged inbox record no longer blocks the rest of the inbox. It's skipped with a warning and left in place.
- Messages, read receipts and watch alerts are synced to disk before they're reported as saved.
- If restoring a team registration fails, Worklist now retries it.

## 0.3.0 - 2026-12-27

- After updating, run `/reload` in each idle Pi session.
- Local scripts and services can now notify a registered agent with `pi-notify`. Notices wait for offline agents and arrive in batches at least 30 seconds apart. Agents can temporarily mute a noisy source.
- Tools can identify the agent that launched them by reading `PI_TEAM_AGENT_ID`. The UUID stays the same if the agent is renamed.
- Pressing Esc or Stop no longer loses queued team messages, task updates, watch alerts or background job notifications. The agent sees them on its next turn.

## 0.2.0 - 2026-12-27

- Job records moved from `.pi/jobs/` in your project to `~/.pi/agent/pi-agent-team/jobs/`. Fully restart a Pi session to move its records; `/reload` keeps using the old folder. Old folders of sessions you won't start again can be deleted by hand.
- Records of jobs finished more than 30 days ago are now deleted, with their output.
- An empty `PI_TEAM_DIR` now uses the default team folder.

## 0.1.1 - 2026-12-24

- The terminal status for background jobs shows 🖥️, the same icon as Team Console.

## 0.1.0 - 2026-12-23

- First release on npm.
