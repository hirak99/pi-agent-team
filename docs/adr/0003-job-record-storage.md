# ADR 0003: Keep job records with the agent, and expire them

**Status:** Accepted, 2026-12-25. Part of Background Jobs.

## Context

`job_run` keeps a small JSON record per job: command, status, times. Output is
separate, in the system temporary directory.

Records used to be written to `.pi/jobs/<session-id>/` in the launch directory.
That put files into people's projects. A folder was made for every session,
whether or not it ran a job, and nothing removed any of it: one working directory
had 58 session folders, 49 of them empty.

Records are already filed by session ID, so they don't need to be in the project.

## Decision

- **Location:** `~/.pi/agent/pi-agent-team/jobs/<session-id>/`. `pi-agent-team/`
  is the one folder for any further data this suite adds. `PI_JOBS_DIR` still
  overrides it.
- **Folders** are created when a job starts, not when a session does.
- **Retention:** a record is deleted, with its output, 30 days after its job
  finished.
- **When:** at session start, at most once a day, without delaying startup.

```mermaid
flowchart TD
    S["A session starts"] --> M{"last-sweep marker<br/>under a day old?"}
    M -->|yes| N["Nothing"]
    M -->|no| R{"For each record:<br/>status"}
    R -->|finished| A{"Finished over<br/>30 days ago?"}
    R -->|running| P{"Process alive?"}
    P -->|yes| K["Keep"]
    P -->|no| O["Leave a dated note<br/>beside the record"]
    O --> B{"Note over<br/>30 days old?"}
    A -->|yes| D["Delete record and output"]
    A -->|no| K
    B -->|yes| D
    B -->|no| K
```

**Abandoned records.** A Pi that dies mid-job leaves a record saying `running`.
It is corrected when that session resumes, which a throwaway session never does.
The sweep does not edit it: a job ending at that moment could have its real
result overwritten. The note starts the clock instead. A reused process number
only means the record is kept longer.

## Moving from the old location

```mermaid
flowchart TD
    U["Session gets the new code"] --> H{"How?"}
    H -->|"/reload"| A["Keep the running supervisor<br/>and its old folder"]
    A --> F["Next full restart"]
    H -->|"full start"| F
    F --> V["Move this session's records,<br/>remove the emptied .pi/jobs/"]
```

A reload must not replace a session's supervisor, because that stops its running
jobs. A session moves only its own records; other sessions' folders stay until
they start.

## Alternatives

| Alternative | Why not |
|---|---|
| Stay in the project | The clutter is the complaint |
| Move, but keep forever | Throwaway sessions pile up in one place instead |
| Sweep only the current session | Never reaches sessions that don't come back |
| Sweep at every start | Repeated work: subagents start sessions often |
| Expire by the record's age | Would delete a long job soon after it ended |
| A timer or cron job | Something extra to install and remove |

## Consequences

- Deleting a project no longer deletes its job records.
- A session resumed after 30 days lists none of its older jobs.
- Nothing is cleaned up while Pi isn't used.
- Old `.pi/jobs/` folders of sessions never started again stay, and can be
  deleted by hand.
