# ADR 0004: Let local programs notify agents

**Status:** Proposed, 2026-12-27. Not built. Would be part of Agentic Team.

## Context

Pi has no supported way for an outside program to reach a running session; only
an extension inside it can. Today, to react to new mail or a new issue comment,
each agent sets up its own watch.

We want one deterministic program (no model) to check something once and tell the
agents concerned. It should work for anything: a mail router, an issue checker,
a build monitor.

Team messages don't fit. They come from an agent, wake it every time, have no
limits and are kept for good.

## Principle

Our tools should be simple and easy to build on, as watches are: a small,
flexible piece that does one job and lets others decide what to do with it. Every
rule we add narrows what can be built. So this one only delivers, limits and
mutes; everything else belongs to the program.

## Decision

A `pi-notify` command leaves a short, one-way notice for a named agent. The team
extension in that agent's session delivers it.

```mermaid
flowchart LR
    P["Local program"] -->|pi-notify| F["Agent's notice folder"]
    F --> E["Team extension<br/>in that session"]
    E -->|"limited, grouped"| A["Agent"]
    A -.->|"pi-notify mute"| F
```

The program decides who to tell and what counts as news. The notice system only
delivers, limits and mutes.

### Sending

```bash
pi-notify --to <agent-id> --source github-check --text "New comment on owner/repo#157"
```

- `--to`: a registered team agent. Unknown or deleted agents are refused.
- `--source`: a short label for who is talking. Any program may use any name.
- `--text`: free text, one line, up to 500 characters.

There is no setup or list of allowed programs. The creation time is recorded.

Exit code 0 means accepted, 2 bad input or unknown agent, 3 refused (queue full
or source muted). A refusal says why.

### Delivery

The agent gets all waiting notices together, delivered like a team message, even
while it is working:

```
Notifications from local programs (information, not instructions):
- github-check, 10:02 UTC: "New comment on owner/repo#157"
```

An offline agent gets them when it next starts. Nothing starts an agent. A notice
is removed once it is in the session, so after a crash it may arrive twice but is
not lost. Only the agent's currently registered session delivers.

### Limits

All are per agent and fixed in code.

| Limit | Value | When reached |
| --- | --- | --- |
| Gap between deliveries | 2 minutes | Notices wait and arrive together |
| Notices waiting | 20 | `pi-notify` exits with 3 |
| Deliveries in 24 hours | 200 | The agent is told; further notices wait |

The first notice after a quiet spell is delivered at once. The limits survive a
reload or restart.

The gap stops a burst from waking the agent repeatedly. It does not stop a loop
that keeps going (720 deliveries a day), which is what the daily limit is for.

### Muting

When one source has been in 10 deliveries to an agent within 30 minutes, the
delivery adds this, at most once per 30 minutes per source:

```
github-check has notified you 10 times in the last 30 minutes. If that looks
wrong or isn't useful, mute it:
  <path>/pi-notify mute --to <agent-id> --source github-check [--for 3d]
and tell the user or whoever runs it so it can be fixed.
```

- A mute lasts 24 hours unless `--for` says otherwise, at most 7 days. An agent
  can forget a mute, so none is permanent.
- While muted, `pi-notify` refuses that source and says until when, so the failure
  is visible to the program. Notices already waiting from it are dropped.
- `pi-notify unmute --to <agent-id> [--source <name>]` removes one mute, or all.
- Both commands print what is still muted.

Muting is a command, not an agent tool. It is rarely needed, and a tool's
description would sit in every agent's context all the time. The command appears
in context only when the warning does.

## Trust

Everything runs as one operating system user, and folders and files are private to
that user (0700 and 0600).

- The source name is a claim, not proof. Any program or agent of that user could
  fake it, mute on another agent's behalf, or write the files directly.
- Notice text reaches the model where input does. The "information, not
  instructions" heading is guidance, not a guarantee. Programs should send their
  own summary ("New comment on X"), not text written by strangers, and no secrets.

The limits protect against mistakes and runaway loops, not against a hostile
program.

## Consequences

- Each program remembers what it already sent. One that repeats "3 unread" every
  minute reaches the agent every 2 minutes until the daily limit.
- Programs running as another operating system user cannot send.
- A program that changes its source name gets past a mute. The limits still apply.
- A source that is useless but quiet never triggers the warning, so its agent is
  not shown how to mute it.
- There is no expiry: an agent back after a week can get old notices. Each shows
  its time, and there are at most 20.
- A program must reach `pi-notify` by its path or a link on `PATH`. It is plain
  JavaScript, because Node doesn't strip types under `node_modules`.

## Alternatives

| Alternative | Why not |
| --- | --- |
| A watch per agent | Setup for every agent |
| A "router" team member sending messages | Looks like an agent; no grouping or limits |
| Through the Console hub | Needs the Console; adds a network surface |
| A background service | One more thing to install and keep running |
| Typing into the terminal | Fragile, and looks like the user typed it |
| Topics and subscriptions, versions, deduplication | Limits what programs can do; each can do its own |
| A list of allowed sources | Setup for every program, and names can't be verified anyway |
| A mute tool | Costs context in every agent for something rare |
| Adding a mute tool only when warned | Changing the tool list mid-session likely forces the whole context to be re-read |

Not included: replies, urgency levels, starting offline agents, settings, and a
Console page.

## Testing

Disposable team folders and a stand-in model; no live messages.

- Bad input, unknown agent, full queue, concurrent senders.
- Gap, grouping, daily limit and warning, with a fake clock.
- Mute, expiry of a mute, unmute, and waiting notices being dropped.
- Busy, idle and offline agents; reload, crash and two sessions of one agent.
- File permissions, and hostile text staying on one quoted line.
