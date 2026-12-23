# Companion plugin compatibility

The extensions here have specific support for the plugins below. None is
required, and [most other Pi extensions](#other-extensions) work too.

| Plugin | Adds | In the Team Console |
| --- | --- | --- |
| [pi-subagents](#pi-subagents) | Temporary helpers inside one agent | Running helpers and their activity |
| [pi-permission-system](#pi-permission-system) | Rules for what an agent may run | [Questions you can answer](../packages/pi-team-console/docs/permission-prompts.md) |
| [pi-tasks](#pi-tasks-use-worklist-instead) | Session task lists | Use [Worklist](../packages/pi-worklist/README.md) instead |

## pi-subagents

```bash
pi install npm:@tintinweb/pi-subagents
```

[pi-subagents](https://github.com/tintinweb/pi-subagents) lets an agent start
short-lived helpers for a review, research or another bounded task.

**Helper or teammate?** A helper works for one agent and ends with its task. A
teammate is a registered agent with its own session, role and memory. Use helpers
for repetitive or parallel work, and teammates for work that needs ownership.
`team_send_message` reaches teammates, not helpers. See
[team policies](team-policies.md).

**In the Console:** the agent's status lists its running helpers with their
activity, and elapsed time and tokens when reported. A helper's model appears
only when the plugin reports the one actually used. Helpers do not appear as
separate agents.

## pi-permission-system

[pi-permission-system](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system)
checks each tool call against your rules, and allows it, blocks it or asks you
first. Follow the [setup steps](../packages/pi-team-console/docs/permission-prompts.md#set-up-pi-permission-system),
which have the tested version, how to install it for one project, and sample rules.

**In the Console:** the question appears above the message box with
buttons to approve or deny it, and you can get a notification. The chat records who answered
and what a rule blocked. A question nobody answers is denied after 15 minutes,
which you can change with `/ask-timeout`. Questions from helpers work too.

It catches mistakes, but it is not a sandbox: a script can still do things the
rules do not see.

## pi-tasks: use Worklist instead

[Worklist](../packages/pi-worklist/README.md) is already included and keeps **one
task list for the whole team**. [pi-tasks](https://github.com/tintinweb/pi-tasks)
normally keeps a separate list for each session. With Worklist:

- agents can assign tasks to each other and are notified about the result
- a task can wait for another agent's task
- the Console has a Tasks page for the whole team

If you already use `pi-tasks`, we recommend switching. Until then, Worklist shows
a warning and stays off, and the Console shows the session's `pi-tasks` list. To
run a task in a subagent, as `TaskExecute` does, ask the agent to start a helper
with `pi-subagents`.

## Other extensions

Most other Pi extensions also work with no extra setup:

- **Tools**, such as web search. Their calls appear in the Team Console chat like
  any other tool call. I use [pi-web-access](https://www.npmjs.com/package/pi-web-access).
- **Model providers**, including bridges to other coding agents. Their models
  appear in the Console's model picker like any other model.
- **Skills, commands and everything else.** Skills and extensions that work in the
  background need nothing special. Anything interactive, such as an extension's
  own commands, dialogs and panels, is used in the terminal. The Console's
  [Terminal tab](../packages/pi-team-console/docs/using-the-console.md#use-the-pi-terminal)
  opens it in the browser for agents running in tmux.

## Answering prompts

An extension that asks [through the Console](../packages/pi-team-console/docs/permission-prompts.md#ask-from-your-own-extension) gets a card there, and you can
answer there or in the terminal. `pi-permission-system`'s questions work this way.

For any other blocking extension dialog, the Console shows **Waiting for
input**, without the dialog or its choices. Answer in the
local Pi TUI, or use **Terminal → Take keyboard** on an eligible connected tmux
session. Terminal access requires `chat` access and exposes the **unredacted**
current pane; do not grant it to someone who should only read chat. RPC,
non-tmux, and offline sessions do not have this terminal view. See
[Use the Pi terminal](../packages/pi-team-console/docs/using-the-console.md#use-the-pi-terminal)
for requirements. A custom UI that does not emit Pi's prompt events may not
show the waiting indicator.
