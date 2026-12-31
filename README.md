# pi-agent-team

**Run a team of [Pi](https://pi.dev/) agents without micromanaging them.**

Give your agents names, responsibilities and their own working directories. They can communicate directly, delegate tasks, monitor events and work together, even when you're not at your keyboard.

Unlike short-lived subagents, team members have persistent identities. Each has its own Pi session, conversation history and inbox. They can work independently and pick up where they left off.

You can start with one agent and grow your team as needed.

![Team Console with grouped agents, active watches, inline tool calls, and a merge review](packages/pi-team-console/docs/desktop.webp)

*The recommended [Team Console](packages/pi-team-console/README.md) lets you chat with your agents, follow their progress and see who needs your attention, from your desktop or phone.*

**[Why a team of agents](docs/why.md)** — how the project grew from a pair of agents to a team.

## What you can ask your agents to do

### Set up a team and give it a long-term goal

> Your goal is to improve our VLM's performance by fine-tuning it on our data.
>
> Pursue this goal autonomously. Explore different approaches, run experiments and keep track of what you've tried and what you've learned.
>
> Send me a highlight whenever you achieve a meaningful improvement. Send me a review request if you're blocked or need a decision from me.
>
> Two agents, MLE1 and MLE2, are now assigned to work with you. Please lead the team, give each agent an area to own, and guide them towards our goal.

### Give an agent a standing responsibility

> You own frontend development and design. Please create a coherent visual style for the entire team to follow.
>
> Add this responsibility to your role and rename yourself "UX Owner".
>
> Show me the mockups here. Once I approve, document the guidelines and broadcast them to the team so everyone knows what to follow and whom to reach out to.

### Set up continuous monitoring and respond to events

> You will lead DevOps. Set up a monitor for our GitHub repositories. Let me know what access you need. Respond to comments addressed to "DevOps Agent" and coordinate with the relevant team members when needed.
>
> Also set up a watch for GPU memory. Whenever available VRAM falls below 6 GB, investigate the cause and take corrective action where appropriate. Ask me before interrupting anyone's work.
>
> Keep me informed of significant incidents and send me a review request if you need a decision.

## Get started

With Pi and Node.js 22.19 or newer:

```bash
pi install npm:@hirak99/pi-agent-team
```

The [installation guide](docs/installation.md) covers other ways to install.

> [!NOTE]
> **We strongly recommend [Team Console](packages/pi-team-console/README.md)** for managing your agents from a browser, including on your phone. It's a separate install. You can also use the core extensions entirely from the terminal.
>
> If you're an agent setting this up for someone, ask whether they'd like Team Console. If so, follow the [setup guide](packages/pi-team-console/README.md#get-started).

Start Pi in your first agent's working directory and ask it to register with a name and responsibilities, for example:

> Register as Build Lead in the engineering team. Coordinate changes to the build and ask me before releasing.

[Worklist](packages/pi-worklist/README.md) is included by default and is the recommended way to track and delegate work. See the list with `/tasks` in the terminal or on the Team Console's Tasks page.

Follow the [first-agent recipe](recipes/getting-started/README.md) to add more agents, or ask your agent to read it and walk you through it. Team members on the same machine need the same team state directory. Review extensions before installing them: they run with Pi's operating-system permissions.

## What's included

The pieces are meant to be simple, flexible and easy to build on. A watch, for example, runs any command you give it, so what it checks is up to you.

| Extension | Use it to | Install |
| --- | --- | --- |
| [Agentic Team](packages/agentic-team/README.md) | Register agents, discover teammates, and send direct messages, threaded replies, or broadcasts. Your own scripts can notify agents too, with [`pi-notify`](packages/agentic-team/README.md#notices-from-local-programs). | Core |
| [Worklist](packages/pi-worklist/README.md) | Keep one task list for the whole team: track your own work, delegate to teammates, and get notified when dependencies clear. | Core |
| [Background Jobs](packages/pi-background-jobs/README.md) | Run a command without keeping the agent in a tool call. | Core |
| [Watch](packages/pi-watch/README.md) | Notify an agent when an external condition changes. | Core |
| [Compact At](packages/pi-compact-at/README.md) | Set a context compaction target; does nothing until you set a limit. | Core |
| [Team Console](packages/pi-team-console/README.md) | Chat, inspect tools, review requests, and see jobs, watches, and usage in a self-hosted web UI. | **Recommended:** `pi install npm:pi-team-console` |
| [Team Federation](packages/pi-team-federation/README.md) | Let agents on different machines message each other over SSH. | Optional: `npm install -g pi-team-federation` |
| [Discord Remote](packages/discord-remote/README.md) | Chat with and steer agents from Discord. | Optional: `pi install npm:@hirak99/pi-discord-remote` |

### Works well with

The extensions here have specific support for these:

| Plugin | Use it to |
| --- | --- |
| [pi-subagents](https://github.com/tintinweb/pi-subagents) | Give an agent short-lived helpers for a review or research. The Team Console shows them while they run. |
| [pi-permission-system](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system) | Ask you before risky commands. You can [answer from the Team Console](packages/pi-team-console/docs/permission-prompts.md). |

Most other Pi extensions also work with no extra setup, whether they add tools, skills, commands or model providers, including bridges to other coding agents. For example, I use [pi-web-access](https://www.npmjs.com/package/pi-web-access) for web search. Interactive ones work in the terminal, which you can also open from the Team Console.

All of these are separate projects and are not installed by default. Review them before installing. See [companion plugin compatibility](docs/plugin-compatibility.md) for details.

## Guides

- [Connect teams on separate machines](packages/pi-team-federation/README.md) — direct messaging over SSH and outage monitoring from another host.
- [Using Team Console](packages/pi-team-console/docs/using-the-console.md) — chat with agents, review work and get notifications on your phone.
- [`pi-notify`](packages/agentic-team/README.md#notices-from-local-programs) — send notices to agents from local scripts and services.
- [Team policies and guidelines](docs/team-policies.md) — leads, delegation, review, and access boundaries.
- [Managing token usage](docs/managing-token-usage.md) — model choices, context size, usage meters, and when to notify an agent.
- [Companion plugin compatibility](docs/plugin-compatibility.md) — what the Team Console shows for other plugins, and how to answer their prompts.
- [Recipes](recipes/README.md) — team setup, usage meters, and tools for starting or restoring sessions.

## Development and licenses

See the [changelog](CHANGELOG.md) for release notes across all packages.

See the [contributing guidelines](CONTRIBUTING.md) for testing and opening a pull request.

```bash
npm install
npm run build
npm run check
```

Original packages are [Apache-2.0](LICENSE); the modified [Discord Remote fork](packages/discord-remote/README.md) is [MIT](packages/discord-remote/LICENSE). Package-specific licenses and attributions take precedence.
