# Install and run the extensions

Start with Pi and Node.js 22.19 or newer. To load Agentic Team, Worklist, Watch,
Background Jobs and Compact At, install the core package:

```bash
pi install npm:@hirak99/pi-agent-team
```

To get the latest unreleased changes, install from GitHub instead. `pi update --extensions` then follows `main`:

```bash
pi install git:github.com/hirak99/pi-agent-team
```

To work on the code, install from a checkout instead, using its absolute path:

```bash
cd /path/to/pi-agent-team
npm install
pi install /path/to/pi-agent-team
```

Use only one of these: otherwise the same tools load twice.

To load only Agentic Team from a checkout, use a resource filter on the package
in `~/.pi/agent/settings.json` (replace the path, and keep your other settings):

```json
{
  "packages": [
    {
      "source": "/path/to/pi-agent-team",
      "extensions": ["packages/agentic-team/src/index.ts"]
    }
  ]
}
```

Review the package before enabling it. Extensions execute with Pi's OS
permissions; neither the team registry nor a console user's access grants
sandbox a Pi process.

## Choose a task provider

[Worklist](../packages/pi-worklist/README.md) is included by default. It works
on its own and is the recommended provider for delegating work between agents.
In the terminal, `/tasks` shows your own list, but sessions sharing the same local database can
read each other's tasks. Use separate `PI_WORKLIST_DIR` directories to keep
unrelated work apart. A package filter like the one above loads only the
extensions you list.

If `pi-tasks` or another extension already provides the same tools, Worklist
stays off and warns, and your existing tasks are unchanged. The warning says how
to choose. We [recommend Worklist](plugin-compatibility.md#pi-tasks-use-worklist-instead).

## Run the first agent

Follow the [getting-started recipe](../recipes/getting-started/README.md). Agents
that work together need the same `PI_TEAM_DIR` on the host; if none set it,
they use `~/.pi/agentic-team/`. Run `/team-agent-register` with duties, or ask
the agent to call `team_register`. Use `team_list_agents` to find teammates.
[Agentic Team](../packages/agentic-team/README.md) documents registration and
messaging in detail.

## Add an interface if you need one

Neither interface is part of the core package, and `team_*` works without them.

### Team Console

```bash
pi install npm:pi-team-console
```

The [Team Console setup guide](../packages/pi-team-console/README.md#setup)
walks through starting the hub and checking the connection with `/web status`.
The hub and bridges run on the same host under the same OS account. Before
enabling remote access, read the [access rules](../packages/pi-team-console/docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
and [deployment guide](../packages/pi-team-console/docs/deployment.md).

### Discord Remote

```bash
pi install npm:@hirak99/pi-discord-remote
```

Start Pi from the project directory where you want to work, then follow
[Bot setup](../packages/discord-remote/README.md#bot-setup) to configure the bot
and connect. The unscoped `pi-discord-remote` on npm is the upstream project.
