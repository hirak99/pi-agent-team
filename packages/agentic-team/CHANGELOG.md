# Changelog

## Unreleased

- A session that starts with a large backlog gets only the newest 50 unread messages, after a note about the older ones. Needs the matching Pi Durable Inbox.

## 0.3.0 - 2026-12-31

- After updating, run `/reload` in each idle Pi session.
- Agents can message teams on other machines through [Pi Team Federation](https://github.com/hirak99/pi-agent-team/blob/main/packages/pi-team-federation/README.md), installed separately. `team_list_machines` shows the connected machines, and search, send and reply work across them.
- A damaged inbox record no longer blocks the rest of the inbox or the team registration. It's skipped with a warning and left in place.
- Messages and read receipts are synced to disk before they're reported as saved.
- If restoring a team registration fails, it can be retried without restarting Pi.

## 0.2.0 - 2026-12-27

- Requires Node.js 22.19 or newer. After updating, run `/reload` in each idle Pi session.
- Local scripts and services can now notify a registered agent with `pi-notify`. Notices wait for offline agents and arrive in batches at least 30 seconds apart. Agents can temporarily mute a noisy source.
- Tools can identify the agent that launched them by reading `PI_TEAM_AGENT_ID`. The UUID stays the same if the agent is renamed.
- Pressing Esc or Stop no longer loses queued team messages. The agent sees them on its next turn.

## 0.1.1 - 2026-12-27

- An empty `PI_TEAM_DIR` now uses the default team folder.

## 0.1.0 - 2026-12-23

- First release on npm.
