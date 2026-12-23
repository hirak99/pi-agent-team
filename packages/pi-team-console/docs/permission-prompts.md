# Permission prompts and questions

With the Team Console, you can answer [pi-permission-system](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system)'s
questions from the browser, so approving a command does not need the terminal. A question shows in the Console and in the
terminal at the same time, and the first answer wins. It is part of the Console, so there is nothing else to install here.

<img src="permission-prompt.webp" width="390" alt="A permission question above the message box, with the command, the rule that matched, a countdown, and buttons to approve once, deny or use the terminal">

## Set up pi-permission-system

Tested with version 57.0.0. The package has frequent breaking changes, so pin the version.

1. Install it for one project, from its folder:

   ```bash
   pi install -l --approve npm:@gotgenes/pi-permission-system@57.0.0
   ```

2. Put your rules in `.pi/extensions/pi-permission-system/config.json`.
   [`examples/permission-config.json`](../examples/permission-config.json) is a starting point. Keep this line, which turns
   the adapter on:

   ```json
   "authorizerChain": ["ask-person"]
   ```

   It is needed in whichever config file you use, including the global one
   (`~/.pi/agent/extensions/pi-permission-system/config.json`). The package only consults what its config names, so the
   Console cannot switch this on by itself. Without the line, questions can only be answered in the terminal, and the
   Console's card says so.

3. Pi loads project settings only for a trusted folder: run `/trust` in the terminal, then restart Pi.

### When nobody answers

A question is denied after **15 minutes**. The agent is told that the user seems to be away, that it should not retry or
work around it for now, and to ask again later. To run the command after all, tell the agent, and it asks again.

`/ask-timeout` exists only for agents that have the permission package.

| Command (chat box or terminal) | Effect |
| --- | --- |
| `/ask-timeout` | Shows the timeout |
| `/ask-timeout 30m` | Sets it for this session and its subagents (`1h`, `1h30m`; 1 minute to 24 hours) |
| `/ask-timeout off` | This session waits until somebody answers |
| `/ask-timeout default` | This session follows the default again |
| `/ask-timeout global 30m` | Sets the default for all sessions without their own |

The default is kept in `~/.pi/agent/pi-ask.json` (or `$PI_ASK_CONFIG`) as `{ "permissionTimeout": "15m" }`. A change
applies from the next question. Each question has its own time, counted from when it was asked.

This does not cover the package's own prompts in the terminal. They have their own setting, `promptTimeoutMs` in the
package's config (milliseconds; the example sets 15 minutes). Pressing a key in such a prompt stops its clock.

## What needs the terminal

- **Protected paths** (`path`) and **files outside the project** (`external_directory`). The package ignores another
  extension's approval for these. Prefer `allow` or `deny` rules for paths, so that they do not ask.
- **Anything that could loosen the checks**, such as changing the rules or starting `pi --no-extensions`.
- **Approving for the whole session, or saving a rule.** *Use terminal* opens the package's own prompt, which can.
- **Commands or details over 20,000 characters.**
- **Every question, if your config lacks the `authorizerChain` line** above.

For a question that only the terminal can answer, the Console still shows it, says why where it can, and has a button to
open the terminal.

## What to know

- **Blocked by a rule** (`deny`): nobody is asked, and the chat shows what was blocked and by which rule.
- **Without the Console**, the package's own prompt is used and nothing changes.
- **Wrapped commands ask even when everything is allowed**, for example `bash -c '…'`. The package cannot see inside
  them reliably.
- **It is not a sandbox.** The rules catch mistakes. A script can still do things they do not see.

## Ask from your own extension

```ts
import { askPerson } from "../../pi-team-console/src/ask/ask.ts";

const answer = await askPerson({
  title: "Where should this release go?",
  detail: "v1.4.0",                    // optional, shown word for word
  source: "release-helper",
  choices: [
    { id: "staging", label: "Staging only" },
    { id: "all", label: "Staging, then production" },
  ],
}, { signal: ctx.signal });

if (answer?.choice === "all") { /* … */ }
```

- It waits for as long as it takes, unless you pass `timeoutMs`.
- `undefined` means no answer: nobody can answer (no Console and no terminal), `signal` cancelled the question, or the
  time ran out (`onTimeout` tells you). Pass `ctx.signal` so that Stop cancels it. Never treat `undefined` as a yes.
- `answer.by` says who answered and where. Names from the Console come from the sign-in.
- A choice can have a `style` (`approve`, `deny`, `link`), a `reason` (the person may add a text; the value is the hint
  in the empty field) and a `record` (how the chat words it, as in "Arnab *approved once*: …").
- In the terminal, Esc picks the `deny` choice if there is one. It never approves.
- Questions from subagents work too. They show in the main session's terminal.

The Console already lets questions use the terminal. There is no tool for agents to ask with.

## How it fits together

Pi loads each extension in isolation and runs subagents in the same process, so open questions live in one process-wide
slot, `Symbol.for("pi-ask:v1")`. The code is in [`src/ask`](../src/ask), and the Console bridge loads it. Everything
about pi-permission-system is in `src/ask/permission-adapter.ts`.
