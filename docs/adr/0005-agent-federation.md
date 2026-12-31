# ADR 0005: Let agents talk across machines

**Status:** Accepted. Agentic Team and `pi-team-federation`.

## Context

An agent on one machine should be able to find a teammate on another, send a
message and get a reply. Each machine's owner decides which agents to expose
and to whom. Sometimes only one machine can SSH into the other. Neither a VPN
nor a publicly reachable server should be necessary.

Most teams run on one machine. They should not have to configure or run
anything new.

## Decision

Connect **direct peers only**. Each participating machine runs one federation
gateway. One connection carries discovery, messages, replies and receipt
queries in both directions. If B and C each connect to A, they can each talk
to A, but they cannot discover or reach each other through A.

```mermaid
flowchart LR
    subgraph A[Machine A]
        TA[Agentic Team] <--> GA[Gateway]
        TA <--> IA[Local inboxes]
        GA --> IA
    end
    subgraph B[Machine B]
        GB[Gateway] <--> TB[Agentic Team]
        TB <--> IB[Local inboxes]
        GB --> IB
    end
    GB <-->|One connection initiated by B| GA
```

`pi-team-federation` owns peer configuration, authentication, connections,
access rules, discovery and remote delivery. It runs independently of Team
Console. Agents do not listen on network ports.

Agentic Team keeps the existing tools. It asks the local gateway about remote
addresses and records enough sender and message identity to route replies and
status checks. Incoming messages go into the recipient's ordinary durable
inbox. The gateway does not need its own copy of that inbox.

Local calls never go through the gateway. Without federation there is no new
configuration, background process, listener or network traffic. The only new
tool is `team_list_machines()`. If a configured gateway fails, local tools
still work and remote operations report that federation is unavailable.

### One SSH connection is enough

Suppose Atlas can SSH into Hermes, but Hermes cannot SSH into Atlas. The
Hermes gateway listens on `127.0.0.1:9876`. On Atlas, the operator runs:

```sh
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:9876:127.0.0.1:9876 hermes
```

The Atlas gateway opens a persistent WebSocket to `127.0.0.1:9876` on Atlas.
Hermes can now send messages back over that same connection. It does not need
another tunnel. The operator manages SSH; the gateway reconnects when the
forward is available again. Other private, encrypted transports work too.

### Who can talk to whom

Pair the gateways explicitly. Each verifies the other's stable identity;
neither a machine name nor a connection from localhost proves identity.
Each gateway vouches for its own registered agents. This protects against
unpaired machines, not against a compromised peer impersonating its own agents.
A peer cannot claim a sender UUID registered here, even if that local agent is
inactive or archived. This also protects readers that only recognize the UUID.
Machine names must match the certificate on both sides; they aren't aliases.

Each side pins the other's public certificate. The connection uses mutual TLS
inside the tunnel. For example, suppose the Dev Agent on Hermes has UUID
`11111111-1111-4111-8111-111111111111` and the Research Agent on Atlas has
UUID `22222222-2222-4222-8222-222222222222`.

Hermes:

```json
{
  "name": "hermes",
  "listen": "127.0.0.1:9876",
  "peers": { "atlas": { "allow": ["11111111-1111-4111-8111-111111111111"] } }
}
```

Atlas:

```json
{
  "name": "atlas",
  "peers": {
    "hermes": { "connect": "127.0.0.1:9876", "allow": ["22222222-2222-4222-8222-222222222222"] }
  }
}
```

`allow` lists **local recipients** exposed to that peer. Here, Hermes agents
can contact Atlas's Research Agent, and Atlas agents can contact Hermes's Dev
Agent. An owner can narrow a grant to particular sending agents and restrict
outgoing contacts. No grant means no access. A connection alone grants nothing.

`expose` is the usual form: each owner lists their own agents for a peer, and
every listed agent can talk with every agent the other side lists. It replaces
`allow` and `send` for that peer, which remain for choosing individual pairs.

```json
{ "peers": { "atlas": { "expose": ["11111111-1111-4111-8111-111111111111"] } } }
```

Apply the same rules to discovery and delivery. Show only agents the caller
may contact. Check again at send time, including replies. A reply is not a way
around a missing or revoked grant. **Grants change on gateway restart**, not
when the file is edited. Stop the gateway first for immediate revocation. A
denied lookup must not reveal whether a hidden agent exists.

### Discovery and addressing

With no configuration, `team_list_machines()` returns:

```json
{ "machines": [{ "name": "local", "is_self": true, "status": "online" }] }
```

On a configured machine it might return:

```json
{
  "machines": [
    { "name": "hermes", "is_self": true, "status": "online" },
    { "name": "atlas", "status": "online" },
    { "name": "orion", "status": "offline" }
  ]
}
```

Include `is_self` **only on the local machine**, always as the boolean `true`.
A peer is online when its authenticated connection is up. That says nothing
about whether a particular agent is running. A disconnected link reports
`offline`; a disabled peer or an unavailable local gateway reports `unknown`.
A diagnostic `last_error` describes the last observed failure, not its root cause.

```js
team_list_agents()                                      // Local, as today
team_list_agents({ machine: "atlas" })                  // One direct peer
team_search_agents({ machine: "*", pattern: "research" }) // Local and direct peers
team_send_message({ machine: "atlas", to: "22222222-2222-4222-8222-222222222222", text: "Please review the results." })
team_reply({ reply_to: "<message-uuid>", text: "Reviewed." })
team_message_status({ machine: "atlas", message_id: "<message-uuid>" })
```

Both roster tools take the same optional `machine` selector. A combined lookup
returns available results and identifies unreachable peers rather than silently
reporting an empty roster. Remote results identify their machine. Do not export
an entire local registration or reveal other agents through its metadata.

Use separate `machine` and `agent_id` fields, including on local results in a
combined lookup. Pass them to `team_send_message` as `machine` and `to`.
No address parsing: `/` is an ordinary character in an agent name. Omitting
`machine` always means local. With peers configured, an implicit local search
or listing includes a short note explaining how to search all machines.

Show the originating machine on remote messages. `team_reply` uses the
recorded origin. Bind grants, replies and retries to machine identity and agent
UUID, never a display name. Reusing a name must not transfer conversations.

### What the sender can rely on

Give the message an ID before sending. The receiving gateway acknowledges it
only after the message file and containing directory have been synced to disk.

| What happened | What the sender sees |
| --- | --- |
| No connection before sending | Not sent: peer offline |
| Destination refuses the request | Not sent: recipient unavailable or not authorized |
| Connection lost or timeout after transmission, before confirmation | Delivery unknown, with the message ID |
| Destination confirms storage | Stored, not necessarily read |
| Registered recipient is stopped but its gateway confirms storage | Stored; delivery waits for the agent to start |

Bound the wait for a response. Do not queue sends for an offline machine or
silently resend on reconnect. An offline **agent** is different: its machine
can still accept mail. This does not change local send rules or start an agent.

If confirmation was lost, the sender can check status or retry with the same
ID. An identical retry after a restart must not enqueue another copy. With the
same pairing, grant, registration and intact records, it confirms the stored
message. Wake status may have changed. Revocation or archival can prevent
confirmation, not undo an earlier delivery. Reject reuse for a different sender,
destination or message. An unknown retry ID is never treated as a new send.

Only the original sender can query remote status. Keep the existing
[inline and reference receipt rules](../../packages/agentic-team/README.md#direct-messages).
An unreachable peer or damaged receipt means **unknown**, not unread. A read
receipt does not mean the agent acted on the message.

## Alternatives considered

- A broker or relay could connect more machines with fewer links, but adds
  another service that can fail and another party that handles messages.
- Polling a mailbox would require a return path or shared storage, and adds
  delay to wake-ups. One persistent link also gives us a heartbeat.
- Using Team Console as the gateway would make agent messaging depend on
  running a web UI and mix human access controls with machine pairing.

## Consequences

There is no central directory, shared filesystem or relay to operate. Each
pair that needs to communicate must connect directly. Losing one link affects
that pair only. Operators must exchange certificates, plan for expiry, supervise
SSH and the gateways, and restart gateways to apply configuration changes.
Replacing a certificate changes the peer identity; old routes do not transfer.

This decision covers direct messages, replies and receipts. Broadcasts,
Worklist assignments, session controls, terminal access and Console history
stay local. See [pairing and outage monitoring](../../packages/pi-team-federation/README.md).
