# Changelog

## 0.2.0 - 2026-12-27

- Requires Node.js 22.19 or newer. After updating, run `/reload` in each idle Pi session.
- Local scripts and services can now notify a registered agent with `pi-notify`. Notices wait for offline agents and arrive in batches at least 30 seconds apart. Agents can temporarily mute a noisy source.
- Tools can identify the agent that launched them by reading `PI_TEAM_AGENT_ID`. The UUID stays the same if the agent is renamed.
- Pressing Esc or Stop no longer loses queued team messages. The agent sees them on its next turn.

## 0.1.1 - 2026-12-27

- An empty `PI_TEAM_DIR` now uses the default team folder.

## 0.1.0 - 2026-12-23

- First release on npm.
