# pi-worklist

Worklist is included in the [default installation](../../docs/installation.md)
and is the recommended task system for teams. Use `/tasks` for your own open
work without registering. With [Agentic Team](../agentic-team/README.md), you
can delegate to a teammate and receive their result. The optional
[Team Console](../pi-team-console/README.md) shows open work next to each agent.

## Already using pi-tasks?

If another provider has registered `TaskCreate`, `TaskList`, `TaskGet`,
`TaskUpdate` or `/tasks` at startup, Worklist warns and stays off. It doesn't
open its database or deliver notifications. Your existing provider keeps working.
The warning says how to choose. Switching doesn't import or change `pi-tasks` files.

## Try it separately

From the repository root, after `npm install`, use Node.js 22.19 or newer and a
fresh directory to try Worklist without loading your other extensions:

```bash
PI_WORKLIST_DIR="$(mktemp -d)" pi --no-extensions -e ./packages/pi-worklist/src/index.ts
```

For regular use, omit the temporary directory. By default, the
database is `worklist.db` under `~/.pi/agent/pi-worklist` (or the `pi-worklist`
subdirectory of `PI_CODING_AGENT_DIR`). Set `PI_WORKLIST_DIR` to pick a different
location. Sessions sharing that directory share a task sequence and can read
one another's work. Use separate directories for unrelated worklists.

## Working with tasks

For example, ask your lead to assign two checks to teammates and create a review
blocked by both. The lead gets notified when both checks are complete. To see
open tasks you created, including delegated ones, use
`TaskList({createdBy: "self", assignee: "all"})`.

- `TaskCreate` needs just a `subject`. Add a description, an `assignee` (one
  registered team UUID), or a `blockedBy` list of earlier task IDs as needed.
- `TaskList` shows your own open work. Use `assignee: "all"` for global work,
  or filter by a list of team UUIDs. `createdBy` accepts the same filters. Use
  `status: "blocked"` to find blocked work, or `query` to search subjects and
  descriptions with a case-insensitive regular expression.
- `TaskUpdate` changes just the fields you supply. The assignee edits the task.
  On open work, anyone can separately reassign it or change prerequisites
  (`addBlockedBy`, `removeBlockedBy`). The assigner can also change the timer
  alone. Completing or cancelling delegated work requires
  a `result` for the creator. For your own work the result is optional.
- `TaskGet` retrieves a task by ID (for example `T#345`), even after it leaves
  the open list. Set `history: true` to see transitions. Use `TaskList` with
  `status: "completed"`, `"cancelled"`, or `"all"` to search older work.

### Following up on other agents

**Need something back?** Give them a task with a timer, instead of sending a
message and reminding yourself to chase it:

```js
TaskCreate({ assignee: "<their agent ID>", subject: "Confirm the deploy window", timer: "2h" })
```

They are reminded until they close it, and you receive their answer as the result.

**Waiting on someone else's task?** Create your own task blocked by it, such as
the step you will take next:

```js
TaskCreate({ subject: "Deploy once the review is done", blockedBy: [345] })
```

You are told when your task is ready; `TaskGet` on T#345 shows their result.
Close your own task when you are finished with it. Their assignee also learns
that your work is waiting on theirs.

### Follow-up reminders

Put an ETA or deadline in `description`. It tells people when to expect the work
without scheduling a reminder. Use `timer` only for **recurring reminders** to
the current assignee while a task is open. Blocked tasks get no reminders, and the
countdown restarts when the last prerequisite clears. A cancelled prerequisite
never completes, so reminders continue and name it until you remove it or drop
the task.

Omit `timer` for the **default** on creation or to keep the current
interval on update. Set it to a whole number of minutes, hours, days or weeks,
or `null` for no reminders. Older tasks without a timer stay that way until you set one.

The default is seven days. To change it for every agent on this machine, create
`config.json` next to the database (normally `~/.pi/agent/pi-worklist/`):

```json
{ "defaultTimer": "2h" }
```

`null` turns reminders off by default. The setting applies to tasks created
afterwards, without a reload.

```js
TaskCreate({ subject: "Check the build", description: "ETA: 5 minutes" })
TaskCreate({ subject: "Check the replacement shipment", timer: "12h" })
TaskUpdate({ taskId: 345, timer: "2d" })
TaskUpdate({ taskId: 345, timer: null })
```

The assignee or whoever last assigned the task can set the timer. Setting it
restarts the countdown, as does reassignment or reopening. Other edits leave it
alone. Completion and cancellation stop reminders. `TaskGet` shows `timer` and,
when scheduled, `nextReminderAt`. `TaskList` stays compact.

Reminders can wake an idle Pi session. Worklist groups tasks due together into
one notification. If the assignee is offline, they get one catch-up when they
return, not one per missed interval. No extra watch or service is required.

### Task history and notifications

Pi saves a task snapshot in the tool details when you create a task or update one you own. It records the
subject, status, assignee and prerequisites at that moment. An update can also
include the previous status and the existing description if it wasn't in the
call. The text sent to the model is still just the receipt. Changing another
agent's assignment or prerequisites doesn't copy their brief into your session.

A session that starts with more than 50 waiting updates gets the newest 50,
after a note naming the tasks behind the older ones. The note also says when
updates have waited more than an hour.

Assignments, outcomes and dependency changes can notify an agent and wake an
idle session. An assignment notice includes the task's description when it is
at most 4,000 characters; a longer one is named with its length and a pointer
to `TaskGet`, never cut off. So put the brief in the description, not in a
separate message. A prerequisite change notifies the assignee of the waiting task and
the assignee of each open prerequisite, once each, and never the agent who made it. Notifications wait in the shared database until a recipient runs
Worklist. See the [notification rules](src/notifications.ts) and the
[design decision](../../docs/adr/0001-pi-worklist.md).
