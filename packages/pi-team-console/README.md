# pi-team-console

**Work with your Pi agents from your browser, on your desktop or phone.**

Leave your agents running on your machine and pick up the conversation from
wherever you are. Follow their progress, steer their work and step in when
they need a decision.

![Team Console on desktop: expanded Engineering team, collapsed Machine Learning team, active watches, and a merge review](docs/desktop.webp)

## What you can do

- **Chat with your agents.** Attach photos or paste screenshots, inspect tool
  calls and send instructions while an agent is working.
- **See who needs you.** Get notified when an agent has a question or needs a
  review. Keep important results and pending decisions on a board.
- **Manage your sessions.** Start and stop agents, switch models and thinking
  levels, and view their terminals.
- **Manage a team.** Organize agents into groups, track delegated tasks, and see
  active watches and background jobs.
- **Use it on your phone.** [Install it as a web app and enable push notifications](docs/using-the-console.md#install-as-an-app-and-notifications).

| Chat | Review board |
| --- | --- |
| ![Chat with an agent on a phone](docs/phone-chat.webp) | ![Pending reviews on a phone](docs/phone-board.webp) |

Team Console is self-hosted, with password-protected access, optional Google
sign-in and configurable access for multiple users.

<a name="setup"></a>

## Get started

You can use Team Console with your existing Pi sessions, even if you only run
one agent.

**We strongly recommend installing [Pi Agent Team](https://github.com/hirak99/pi-agent-team)
alongside Team Console.** It lets your agents communicate, delegate tasks, run
background jobs and watch for events. The Console brings these together in one
place.

With Pi and Node.js 22.19 or newer:

```bash
pi install npm:@hirak99/pi-agent-team
pi install npm:pi-team-console
```

Already installed Team Console from pi.dev? You only need the first command
above to add Pi Agent Team. For other ways to install, see the
[installation guide](../../docs/installation.md).

For a personal Console, keep one login and leave agent access rules unset.
No agent allowlist is needed.

**First-operator permissions.** When setting up a Console for its trusted owner
(including automated setup), explicitly enable all available operator
permissions for that first account using the [Configuration guide](docs/configuration.md).
Leave them off if the owner asks for a restricted setup, and don't copy the
operator grants to later accounts by default.

### 1. Start the hub

```bash
cd ~/.pi/agent/npm
./node_modules/.bin/pi-team-console init --user operator --name 'Console Operator'
./node_modules/.bin/pi-team-console serve
```

Choose a password of at least 10 characters when `init` prompts you. Leave
`serve` running, open `http://127.0.0.1:8787/` on the same machine and sign in
as `operator`. To connect from your phone, see the
[deployment guide](docs/deployment.md#serve-below-a-path-with-tailscale).

<a name="2-load-the-bridge-in-pi"></a>

### 2. Connect your Pi sessions

New Pi sessions connect automatically. For an existing session, wait until it
is **idle**, then run `/reload` in Pi. Check the connection with `/web status`.

In the Console sidebar, expand **Other sessions** to find sessions that haven't
registered as team members. With one login and no access rules, you can also see
all registered agents, including offline ones.

## Try it out

Pick a session in the sidebar and send it a message:

> Read the README in this project. What does it do, and how do I run the tests?
> Don't change anything.

Click a tool call in the chat to see what the agent ran. If you installed Pi
Agent Team, try giving the agent a name and a role:

> Register as Build Lead in the engineering team. Coordinate changes to the
> build and ask me before releasing.

The agent now appears by name in the sidebar. Follow the
[first-agent recipe](../../recipes/getting-started/README.md) to add teammates.

## How it works

The **hub** serves the web app and stores chat history. It runs independently
of Pi. The **bridge** is the extension that `pi install npm:pi-team-console`
loads in Pi. It forwards session activity to the hub and delivers prompts from
the browser. Both run on the same host under the same OS account. The separate
`team_*` tools work without either one.

Only top-level TUI and RPC sessions with the bridge loaded connect, not
subagents or print/JSON runs. Chat from before the bridge was loaded is not
imported. If a session is missing, check `/web status`, then follow
[bridge troubleshooting](docs/deployment.md#troubleshoot-the-bridge).

`init` creates `~/.pi/agent/pi-team-console/config.json` (mode `0600`) and
stores passwords as scrypt hashes. For scripting, use `--password-stdin`.
Stop a foreground hub with `Ctrl+C` and rerun `serve` to restart it. For
unattended startup, see [Deployment](docs/deployment.md).

### Running from a checkout

Instead of the npm packages, follow the [checkout instructions](../../docs/installation.md)
and run the same `./node_modules/.bin/pi-team-console` commands from the
repository root. Add the absolute path to `packages/pi-team-console/src/bridge/index.ts`
to the `extensions` array in `~/.pi/agent/settings.json`, or try it in one
session with `pi -e "$PWD/packages/pi-team-console/src/bridge/index.ts"`.

### Later: add another user or limit access

Use `./node_modules/.bin/pi-team-console add-user reviewer --name Reviewer` to
add a user or reset a password (`--password-stdin` works here too). Before
[reloading the hub's configuration](docs/configuration.md#config-file-and-reloads),
set the new user's [access rules](docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
if they should not be able to chat with all registered agents. Adding a second
user also hides **Other sessions** for users without an explicit `ephemeral`
grant. To keep seeing them yourself, set `access.users.operator.ephemeral` to
`"chat"` using your actual operator ID, not a grant for everyone.

## Guides

- **[Using the Console](docs/using-the-console.md):** find agents, send messages,
  handle reviews, switch models, use Scratch and the terminal, and get notified.
- **[Tasks](docs/using-the-console.md#browse-all-tasks):** track open work from
  [Worklist](../pi-worklist/README.md), the default task provider. Existing
  `pi-tasks` session files are [also supported](../../docs/plugin-compatibility.md).
- **[Permission prompts](docs/permission-prompts.md):** approve or deny an
  agent's risky commands from the browser.
- **[Configuration](docs/configuration.md):** manage user access, sidebar groups,
  retention, model allowlists, launch profiles, quota meters, and push settings.
- **[Deployment](docs/deployment.md):** run the hub as a service, put it behind
  HTTPS, enable Google sign-in, and troubleshoot the bridge.

### Using the Console

- <a name="what-you-see"></a>[Sidebar, agent status, and the board](docs/using-the-console.md#what-you-see)
- <a name="sending-a-chat-message"></a>[Sending a chat message](docs/using-the-console.md#sending-a-chat-message)
- <a name="slash-commands-in-the-web-chat"></a>[Slash commands in web chat](docs/using-the-console.md#slash-commands-in-the-web-chat)
- <a name="choose-a-model-and-thinking-level"></a>[Model and thinking-level picker](docs/using-the-console.md#choose-a-model-and-thinking-level)
- <a name="start-and-close-unregistered-sessions"></a>[Start and close unregistered sessions](docs/using-the-console.md#start-and-close-unregistered-sessions)
- <a name="use-the-pi-terminal"></a>[Use the Pi terminal](docs/using-the-console.md#use-the-pi-terminal)
- <a name="install-as-an-app-and-notifications"></a>[Install the app and turn on notifications](docs/using-the-console.md#install-as-an-app-and-notifications)
- <a name="agent-tools"></a>[Agent tools](docs/using-the-console.md#agent-tools)

### Configuration

- <a name="optional-group-agents-in-the-sidebar"></a>[Group agents in the sidebar](docs/configuration.md#optional-group-agents-in-the-sidebar)
- <a name="access-who-may-see-and-talk-to-which-agent"></a>[Who can see and talk to each agent](docs/configuration.md#access-who-may-see-and-talk-to-which-agent)
- <a name="unregistered-session-visibility-and-retention"></a>[Unregistered session visibility and retention](docs/configuration.md#unregistered-session-visibility-and-retention)
- <a name="applying-access-changes"></a>[Apply access changes](docs/configuration.md#applying-access-changes)
- <a name="limit-model-switches-per-user"></a>[Limit model switches per user](docs/configuration.md#limit-model-switches-per-user)
- <a name="tool-call-details"></a>[Tool call details](docs/configuration.md#tool-call-details) and <a name="notification-text"></a>[notification text](docs/configuration.md#notification-text)
- <a name="server-stats-optional"></a>[Server stats and quota meters](docs/configuration.md#server-stats-optional)

### Deployment

- <a name="running-the-hub-as-a-service"></a>[Run the hub as a service](docs/deployment.md#running-the-hub-as-a-service)
- <a name="serve-below-a-path-with-tailscale"></a>[Serve below a path with Tailscale](docs/deployment.md#serve-below-a-path-with-tailscale)
- <a name="optional-google-sign-in-for-approved-users"></a>[Google sign-in for approved users](docs/deployment.md#optional-google-sign-in-for-approved-users)
- <a name="security-model"></a>[Security model](docs/deployment.md#security-model)
- <a name="renamed-from-pi-web-ui"></a>[Migrate from `pi-web-ui`](docs/deployment.md#renamed-from-pi-web-ui)

## Development

See the [changelog](CHANGELOG.md) for what changed in each release.

```bash
npm run check --workspace=pi-team-console   # typecheck + tests
```

The browser app in `web/` is plain ES modules with no build step; the hub
serves `marked`, `dompurify` and `katex` from `node_modules` under `/vendor/`.
The wire protocol is in `src/protocol.ts`; the browser mirrors it by hand, so
change it additively.
