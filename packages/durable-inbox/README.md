# pi-durable-inbox

Agents should be able to notify teammates reliably even across a reload or
restart. Durable Inbox writes each message to disk before trying to deliver it,
then hands it to Pi's native messaging API. Pi can steer a busy agent or wake an
idle one without using the terminal's input buffer. The file remains available
if immediate delivery fails.

This is a library used by [Agentic Team](../agentic-team/README.md) and
[Watch](../pi-watch/README.md), not an extension to install on its own. It
provides:

- `MessageStore`: one file per direct message, atomic writes, no database.
  Direct inboxes live at `inboxes/<recipient>/<id>.md`. Identity validation
  is the consumer's concern; the store enforces body limits and read semantics.
  Direct messages may carry an optional shared broadcast ID and audience metadata (teams, and the names of agents selected explicitly) without changing
  their per-recipient identity or read-receipt behavior.
- `InboxDelivery`: watches a recipient's inbox and delivers unread messages
  through a caller-supplied native sender, never via terminal or user-input
  injection. Delivery format and sender identity are consumer hooks, so
  different packages keep different semantics over the same proven mechanics:
  deduplicated, offline-queued and delivered on startup. For in-process reload
  handoffs, `stop({ preserveDelivered: true })` retains successfully notified
  IDs, `snapshotDelivered()` exports them, and `start(recipient, snapshot)`
  suppresses duplicate backlog notifications. Queued-but-unsent IDs remain
  eligible for the replacement runtime's scan. Ordinary stop/start and cold
  startup retain the existing unread-backlog behavior. A consumer can cap that
  backlog with the `backlog` hook: only the newest are delivered, and the older
  ones stay unread.
- `createNativeNotifier`: called once while an extension loads, returns a
  function that sends a visible custom Pi message with a package-specific
  renderer. Pi steers an active run and starts a new run when idle. Neither path
  uses `pi.sendUserMessage` or modifies the interactive editor. Stopping an agent
  empties Pi's queue; messages still waiting there are saved to the session
  without starting a turn, and the agent reads them on its next one.

## Durability and recovery

Before reporting a successful send or receipt, the store syncs the file, publishes
it atomically, then syncs the containing directory. Concurrent readers keep the
first receipt. This requires a filesystem that supports directory sync and hard
links. If the last sync fails, the file may already be visible. Check the inbox
before resending; a new send creates a new ID.

A missing receipt means unread. A damaged or mismatched receipt means **unknown**:
the store will neither claim a read nor automatically replay that message. Inbox
scans skip a damaged pair, leave the files in place, and report the count and up
to three examples through `ReadMessageOptions.onIssue` (stderr by default).
`InboxDelivery` forwards this warning to its error handler. A targeted read,
receipt write or status check for that record fails. A directory-level failure
still fails the scan; it is not an empty inbox.

## Development

```bash
npm run check --workspace=pi-durable-inbox
```
