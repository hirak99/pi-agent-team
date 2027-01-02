# Changelog

## Unreleased

- The `⚑` and `★` shortcuts at the top count open reviews and highlights in every chat, not only the open one.
- The message box names the agent you are writing to, such as `Message Engineering Lead…`.
- See task reminders: on the Tasks page, in an agent's task list and on task chips. The last two need the matching Pi Agent Team and a `/reload`.
- On desktop, start typing or paste anywhere and it goes to the message box.
- Agents can withdraw their own reviews and highlights with `web_withdraw`. The tool's chip links to the card it closed. A new card can no longer reuse the title of one that is still open. Restart the hub and `/reload` your Pi sessions.

## 0.4.0 - 2026-12-31

- After updating, restart the hub, refresh your browser and `/reload` your Pi sessions.
- Attach, paste or drop images into a message.
- Search a chat from its header.
- Flags and highlights waiting for you show in the chat header.
- Open a tool chip to see its result, edit diff or written content. This is off by default: [set `toolOutputs`](docs/configuration.md#tool-outputs-off-by-default) after checking who has chat access.
- Task chips show the change, and the task's description when recorded. This needs Pi Agent Team 0.4.0.
- Messages to and from another machine show its name.
- Sessions started from the Console get a 120×40 terminal.
- Reloading a session from the Console no longer leaves it offline, and overlapping reloads run once.

## 0.3.1 - 2026-12-27

- After updating, restart the hub and refresh your browser.
- New messages and tool calls no longer reset your scroll position inside an open chip or collapse the long reply you're reading.
- Pinch-zooming in Desktop site mode on a phone no longer moves the message box up.

## 0.3.0 - 2026-12-27

- After updating, restart the hub and `/reload` your Pi sessions. Sessions the Console started before the update have no Terminal tab until you close and start them again.
- **Start** reopens an offline agent's session from the Console.
- `/quit` in the chat box quits a session, after a confirmation.
- The Terminal tab shows colors. **Detach terminal** is gone, and **Reconnect** appears only if the view drops.
- The model picker lists every model you can use, even in a session limited to a few in the terminal.
- HTML in messages shows as typed, so `a<b and b>c` no longer loses characters or turns bold. Only `<br>`, `<details>` and `<summary>` still work.
- Separators, table borders and quote bars are visible in your own messages.
- Sessions started from the Console now find your team. Before, they could start without it.
- Sessions started from the Console keep their Terminal tab under a group-writable home folder.

## 0.2.0 - 2026-12-24

- Agents stopped at a terminal prompt or a question now show a red **!**, so they no longer look like agents waiting on subagents. Terminal prompts count in **Needs you**, and folded and muted teams show how many are waiting.
- If none of the connected sessions has the team tools, a note says why there are no teams or tasks and how to install the core. The Tasks page says the same.

## 0.1.0 - 2026-12-23

- First release on npm.
