# pi-agentic-team

Give Pi agents standing roles and let them coordinate in real time. A teammate's
message can steer a busy agent or wake an idle one. The registry tracks who is
reachable, and [Durable Inbox](../durable-inbox/README.md) keeps messages and
read receipts on disk through `/reload` and process restarts. Team Console and
Discord are optional; neither is required for agents to talk to each other.

For work that needs an assignee and a result, use [Worklist](../pi-worklist/README.md),
included by default. Find the teammate with `team_search_agents` and pass their
UUID as `assignee` to `TaskCreate`. Messages still work without Worklist.

See [Team policies and guidelines](../../docs/team-policies.md) for examples of
leads, duties, and when to bring a decision to a person.

## Installation

Agentic Team loads by default from the monorepo:

```bash
pi install npm:@hirak99/pi-agent-team
```

See [installation](../../docs/installation.md) for a local checkout or to load
this extension alone. For one run from a checkout with its npm dependencies
installed, use `pi -e /path/to/pi-agent-team/packages/agentic-team/src/index.ts`.

Review and trust the source before installation. Like every Pi extension, it runs
with the same operating-system permissions as Pi.

By default, team state is stored in:

```text
~/.pi/agentic-team/
```

Set `PI_TEAM_DIR` when launching Pi to use a different shared directory. All
agents on a team must use the same directory.

## Register the current session

As the human:

```text
/team-agent-register Review repository changes and run the test suite.
```

Or ask the current agent to register itself. It can call:

```text
team_register(duties="...", name="optional-name")
team_register(duties="...", teams=["dev", "ops"])  # optional multi-team membership
```

The tool returns only the generated team agent UUID needed for routing.
Registration captures the Pi session ID, CWD, process ID, and tmux pane when
available. Tmux is used only for pane liveness checks, never for message input.
The registration identity is persisted in the Pi session. An in-process
`/reload` preserves the active registration, agent UUID, instance UUID, and
inbox deduplication state without a deactivate/re-register cycle. A full
process resume restores the same team UUID with a fresh instance UUID. `teams` is
optional: omitting it leaves a new agent unassigned and preserves existing
memberships during re-registration. Passing an explicit list replaces all
memberships, and `teams=[]` clears them.

If a saved registration is unreadable at startup, Worklist refuses task
operations rather than treating the session as unregistered. Its normal retries
can restore the same agent after the record is repaired, even while Pi is idle.
They cannot move the registration to a different session or folder, replace a
running owner, or create a new agent. If ownership has changed, verify which
session should be active before resuming it. Do not use `team_register` to
repair an unreadable record.

## Update the current registration

Agents can change their own profile without re-registering or resubmitting
unchanged properties:

```text
team_update(name="new-name")
team_update(duties="Maintain extensions and review releases")
team_update(teams=["dev", "ops"])
team_update(teams=[])  # leave all teams
```

At least one property is required. Omitted properties are preserved, while an
explicit `teams` list replaces the complete membership list after validation,
deduplication, and sorting. Updates preserve the agent and instance UUIDs and
registration history. The responsibilities revision changes only when the
duties text actually changes. The tool returns `Team registration updated.`;
use `team_get_self()` for the resulting focused registration summary.

## Update current responsibilities

```text
/team-agent-responsibilities Review changes, run tests, and report regressions.
```

This updates the current registered session only. The registry stores a revision
and update timestamp, and the command sends the revised responsibilities to the
running agent as a custom notification. Agents can inspect their own
responsibilities with `team_get_self()` and other agents' responsibilities with
`team_list_agents()`.

A session outside tmux can still register and receive native inbox delivery.
Without a tmux pane, liveness relies on the registered process ID.

<a name="the-agents-name-in-the-environment"></a>

## The agent's name and ID in the environment

A command-line tool can read `PI_TEAM_AGENT_ID` to identify the agent calling
it, without hard-coding a UUID or asking the agent to pass one. Commands,
background jobs and watches started by a registered agent inherit both variables:

| Variable | Value |
| --- | --- |
| `PI_TEAM_AGENT` | The exact registered name, for example `Build Lead`. Names can change and need not be unique. |
| `PI_TEAM_AGENT_ID` | The agent's team UUID, the same ID returned by `team_get_self_uuid`. It stays the same across renames. |

Both are restored on `/reload` and when the session resumes. They are unset in
an unregistered session and cleared when an agent deletes its own registration.
Treat an empty value as unknown. Already-running commands keep the values they
inherited when they started. Use the ID for attribution, not authentication:
a caller can set its own environment variables.

These variables belong to the Pi process, not to a tool call. In-process
subagents share the parent's identity in the environment. Starting or stopping
one leaves both values alone. A subagent should not register itself with
`team_register`: that would replace both values for the whole process.

## Compaction note

After Pi compacts a registered agent's context, the agent gets one line:

```text
Compacted 2026-12-22 13:43 UTC (manual, #45 this session, 152k tokens before).
```

The reason is `manual`, `automatic`, `automatic at the 280k limit` (set with
[Compact At](../pi-compact-at/README.md)) or `automatic, context overflowed`. The
note never starts a turn: an idle agent sees it on its next one, and a working
agent may see it one step later. Other sessions, including subagents, get no note.

## File lists in summaries

Pi adds the path of every file an agent has read or changed to each compaction
summary, and carries the whole list into the next one. In a session that runs for
weeks this can reach tens of thousands of tokens. For a registered agent, this
extension leaves the lists out; Pi writes the rest of the summary as usual, and its
text still names files. Other sessions, including subagents, keep Pi's behaviour.
There is no setting for this. [ADR 0002](../../docs/adr/0002-compaction-file-lists.md)
has the reasons and risks.

Pi may fix this itself. At an agent's first compaction after a load, the extension
compacts a small made-up session in memory, without calling a model, to check that
Pi still carries every old path forward. If Pi does not, or anything fails, Pi's
own behaviour applies and one warning is shown.

To remove the feature, delete `src/drop-file-lists/`, its import and call in
`src/index.ts`, `test/drop-file-lists.test.ts` and this section. Pi then starts its
lists again; earlier paths are not added back, but remain in the session file.

## Agent tools

| Tool | Purpose |
| --- | --- |
| `team_register` | Register or reactivate the current session; optionally replace team memberships |
| `team_update` | Partially update this agent's name, duties, or full replacement team list without changing identity |
| `team_get_self_uuid` | Return this agent's persistent team UUID |
| `team_list_machines` | List this machine (`is_self: true`) and its direct peers, if configured |
| `team_get_self` | Return focused identity, role, instance, and liveness information |
| `team_search_agents` | Find active registrations by regex on registered name, Console alias, or UUID; get team tags when present |
| `team_list_agents` | Browse the roster for duties, teams, liveness, Console aliases, and reported model; optionally filter by `teams` or include inactive/archived entries |
| `team_send_message` | Persist a direct message and deliver a steering/idle-wakeup notification |
| `team_broadcast` | Deliver durable direct messages to chosen agents, chosen teams, or (`all: true`) every active agent |
| `team_reply` | Reply to a direct message with automatic recipient resolution and `reply_to` threading |
| `team_read_messages` | Read the current direct inbox, including broadcasts; inbox reads record receipts |
| `team_message_status` | Optionally check the read status of a message sent by this agent |
| `team_delete_member` | Archive a registration without deleting message history |

Use `team_search_agents` for targeted lookup and `team_list_agents` for browsing the roster. For example:

```json
{"pattern":"^research|\\b(?:release|validation)\\b","limit":5}
```

Each match includes `agent_id`, `name`, and `matched_fields`, plus `alias` and
`teams` when present. Only a match for the calling agent includes `is_self: true`.
Use `agent_id` to address a teammate; use `teams` for team broadcasts. The regex is case-insensitive and tested separately on name, alias,
and UUID, not on team tags. Use a bare JavaScript pattern without `/.../`
delimiters. Results follow the roster's name order and default to 10 matches
(maximum 30). `truncated: true` means more agents matched. Patterns are limited
to 256 characters, and expensive searches time out.

Users can edit aliases in the Console, and aliases may change more often than
registered names. Alias lookup is optional: it uses the local Console hub's
private Unix socket and requires both to use the same team registry. Without a
compatible running hub, search still works on registered names and UUIDs, and
the roster and inbox continue to work without aliases. `PI_TEAM_CONSOLE=off`
skips alias lookup.

`team_search_agents`, `team_list_agents` and `team_get_self` also show the
hierarchy set by the group leads in the
[Console layout](../pi-team-console/docs/configuration.md#optional-group-agents-in-the-sidebar):

```json
{
  "leads": [{ "agent_id": "<uuid>", "name": "Test Engineer", "alias": "Release checks" }],
  "reports_to": { "agent_id": "<uuid>", "name": "Build Steward" }
}
```

`leads` lists the agents this one leads, and `reports_to` is its direct lead.
`name` is the registered name; `alias` appears only if one is set. A field is
omitted when it does not apply, and both are omitted without a compatible
running hub. Layout edits show on the next call. The hierarchy does not grant
permissions or change who owns a task, and only active agents are included.

`team_list_agents` includes `model` (`provider/model-id`) for live agents that
have reported it. Both the querying agent and the agents it wants model info for
need the new extension. They can reload independently: older sessions keep
working, and offline agents or sessions that have not reported a model omit
that field.

### Agents on other machines

No setup is needed for one machine. To connect another team, see
[Pi Team Federation](../pi-team-federation/README.md). It works over one SSH
forward and does not require Team Console.

`team_search_agents` and `team_list_agents` default to local results. When
peers are configured, a note reminds you of this. Use `machine: "*"` for all
direct peers and this machine, or a machine name for one. A disconnected peer
appears in `unreachable`. Remote discovery exposes only permitted names and
UUIDs, plus status and process liveness on roster listings. As for local
results, inactive registrations need `include_inactive: true`. Aliases, team
filters, hierarchy and archived registrations stay local.

Use the returned `machine` and `agent_id` separately: pass `machine` and
`to` to `team_send_message`. For remote status, pass `machine` and `message_id`
from the send result to `team_message_status`. `team_reply` automatically uses
the original machine. Unlike local sends, an online gateway can store messages
for a stopped agent. A confirmed send is not a read receipt.

### Direct messages

These are for agents writing to each other. For a script or other program, use
[`pi-notify`](#notices-from-local-programs).

For local delivery, call `team_send_message` with the recipient's team UUID and text. The
extension first verifies that the recipient is active and live, then writes the
message atomically and returns `wake_status: "queued"`. The recipient's
in-process inbox watcher uses a visible custom `pi.sendMessage()` notification
with a `[team]` renderer; it never enters Pi's user-input path or modifies the
interactive editor. If the agent is busy, the notification steers the active
turn immediately. If the agent is idle, Pi starts a new turn. Unread
messages are also delivered when a registered session starts: only the newest 50,
after a note saying how many older ones stay unread. The note also says when
they have waited more than an hour, so check they're still current.

Delivery defaults to `inline`, so the native message includes the sender UUID,
message UUID, and complete body:

```text
Team message from Sender (alias: Review Desk) (<sender-uuid>), message <message-uuid>:

Please review the PR and reply when it is merged.
```

The recipient can process the message immediately. When a response is requested
or useful, it calls `team_reply` with the incoming message UUID as `reply_to`;
the tool validates that the original was a direct message addressed to this
agent, resolves the original sender automatically, and preserves threading:

```text
team_reply(reply_to="<message-uuid>", text="Review complete")
```

A normal assistant response is not delivered to the originating agent. No
acknowledgment is required merely because a message was received or read.
Watch notifications are not direct-reply requests.

Reply notifications include `in reply to <message-uuid>` when threaded. Both
`team_send_message` and `team_reply` default to `delivery="inline"`; either
can use `delivery="reference"` for sensitive content. The native reference
message contains only sender/message/thread metadata, and the recipient uses
`team_read_messages(message_id=...)` to retrieve the body. Both types of
notification show the sender's Console alias when available. Inbox reads return
`from` (the sender UUID), `from_name` when known, and `from_alias` when available.
Aliases are looked up at delivery or read time, not saved with the message.

Inline messages record a read receipt when the receiving extension sends the
custom notification. Reference messages record one when the recipient reads
the inbox. The sender can optionally inspect
`team_message_status(message_id=...)`; receipts do not wake the sender or start
another model turn. The message file remains the durable record if native
delivery fails. Watcher errors appear in Pi or on stderr. A delivery failure
does not invalidate a verified registration or prevent Worklist lookups.

If a message or its receipt is damaged, `team_read_messages` returns the healthy
messages and a `warnings` list. A targeted read or status check for the damaged
record fails: its read status is unknown. The agent does not replay it or
replace the receipt. If saving a receipt fails after a message was read, that
message is returned with `receipt_unconfirmed: true` and may arrive again.

Preserve both files before recovery. Restore a verified copy if available, or
ask the sender to confirm what needs resending. Do not delete a receipt just to
silence the warning: a missing receipt makes the message eligible for replay.
After fixing a failed watcher, use `/reload` when the session is idle.

### Broadcasts and team membership

`team_broadcast` creates one ordinary direct inbox message per selected active,
live recipient. The audience must always be said, with any of:

- `agents`: a list of team agent IDs (from `team_search_agents` or `team_list_agents`);
- `teams`: a list of team names;
- `all: true`: every active agent, including unassigned ones.

`agents` and `teams` together select their union, with each agent counted once.
`all: true` cannot be combined with the others. A call that names no audience is
refused, and so is an empty list, so a forgotten or mangled parameter can never
reach everyone. There is no limit on how many agents or teams a call may name.
The sender is always excluded; inactive or stale agents are skipped and counted
in the result, and ids that match no registered agent are returned as
`unknown_agent_ids` while the rest are still sent.

```text
team_broadcast(agents=["<evaluation agent id>", "<training agent id>"], text="GPU queue is free after 14:00")
team_broadcast(teams=["dev", "ops"], text="Please review the deployment plan")
team_broadcast(teams=["ml"], agents=["<release agent id>"], text="Please check the proposed test run")
team_broadcast(all=true, text="Status check for every active agent")
```

To see who a team broadcast would reach, list the team first:
`team_list_agents(teams=["ml"])` returns the members of any of the given teams
(an empty list is rejected; a team with no members gives an empty result).

Each recipient's message says who it was for: `Team broadcast from Build Lead
(<id>) to ml, Release Coordinator, message <id>:`, with the teams first and then the
names of the agents listed (as they were when sent), or `to all agents`.

Each recipient gets an independent durable message ID and normal read receipt;
all messages share one `broadcast_id`. The result reports recipient, inactive,
and failed counts plus per-recipient delivery IDs for `team_message_status`.
Inline and reference delivery work exactly as for direct messages. Recipients
reply to the sender with `team_reply`; no automatic acknowledgments or
broadcast-reply storms are generated.

### Deleting a member

Inactive members can be deleted directly. Deleting an active member requires
`confirm=true`. Deletion:

- Moves the registration to `agents/archived/`
- Clears its transport
- Preserves all inbox history
- Does not terminate the member's Pi process

## Notices from local programs

Any program or script you run can leave a short, one-way notice for an agent,
with no setup:

```bash
pi-notify --to <agent-id> --source github-check --text "New comment on owner/repo#157"
```

One checker can watch something for the whole team, without a model, and tell only
the agents concerned. It decides what counts as news and remembers what it sent.
If only one agent needs it, a [watch](../pi-watch/README.md) is simpler.

- **`--to`** is the agent's team ID. The agent can tell you its own.
- **`--source`** is a label of your choice: lowercase letters, digits, `.`, `_` and
  `-`, up to 48.
- **`--text`** is up to 500 characters and is all the agent gets, so say what to
  open and where.

A busy agent gets notices between tool calls, an idle one is woken, and an offline
one gets them when it next starts. The first notice after a quiet spell goes
through immediately. Further notices arrive together, at least 30 seconds
between batches. There is no daily limit. Up to 20 notices per source and 100
in all can wait for an agent.

| Exit code | Meaning |
| --- | --- |
| 0 | Stored, not necessarily read |
| 1 | Failed; it may or may not be stored |
| 2 | Bad input or unknown agent |
| 3 | Full; try later |
| 4 | Muted by the agent until the time given |

Failures also print one line to standard error. In a shell script, check the exit
code or use `set -e`.

An agent that keeps being woken by one source is told how to mute it:

```bash
pi-notify mute --to <agent-id> --source github-check --for 3d   # 24 hours if left out, at most 7 days
pi-notify unmute --to <agent-id>                                # or one --source
```

The command is `bin/pi-notify.mjs` in this package. After `pi install`, it is also at
`~/.pi/agent/npm/node_modules/.bin/pi-notify`. Link it into a folder on your `PATH`,
or use its full path, as cron needs.

The source name is not verified, and notices reach the model, so don't pass on text
written by strangers, or secrets. [ADR 0004](../../docs/adr/0004-local-program-notifications.md)
has the details.

## Storage layout

```text
team/
├── agents/
│   ├── <agent-uuid>.json
│   └── archived/
│       └── <agent-uuid>.json
├── notices.db            # notices from local programs
└── inboxes/
    └── <agent-uuid>/
        ├── <message-uuid>.md
        └── <message-uuid>.md.read.json
```

Messages are Markdown files with YAML-compatible frontmatter. Legacy
`comm_channels/` files are left untouched for forensics; the extension no longer
reads or writes them.

Shutdown deactivation is compare-and-swap on both agent UUID and instance UUID,
so an old process cannot deactivate a newer instance. Clean shutdown is covered
by Pi's `session_shutdown` lifecycle event; crashes are reported as stale by
liveness checks.

## Development

See the [changelog](CHANGELOG.md) for what changed in each release.

Requirements: Node.js 22 or later and npm. Tmux is optional and used only for
pane liveness checks.

```bash
npm install
npm run check
```

The checks run strict TypeScript checking and Node's built-in test runner.
The compaction tests run Pi's own compaction. To test a new Pi version before
updating, run `PI_DIR=/path/to/node_modules/@earendil-works/pi-coding-agent npm test`.
Extensions are loaded through Pi's TypeScript runtime, so no build step is
required.

## Current limitations

- Native inbox delivery requires the recipient's registered Pi process to be running
- Broadcast delivery is best-effort per recipient; partial failures are reported
- No heartbeat writer; liveness is checked on demand
- No remote hosts or cross-machine transport
- Registry and messages are trusted local files, not an authentication boundary
- Agent messages do not grant additional permissions or deployment authority

## License

[Apache License 2.0](LICENSE)
