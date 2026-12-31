# Pi Team Federation

Connect two [Agentic Team](../agentic-team/README.md) installations so their
agents can discover one another, send direct messages, reply and check receipts.
One SSH forward is enough for traffic **in both directions**. No public port,
Team Console, VPN or shared filesystem is needed.

A useful first deployment is a monitor on a separate power supply. It can
report that the connection to your main host has gone down even when nothing
on the main host can send an alert.

On one machine, install nothing extra. Local messaging does not use the gateway.

**Already have SSH access?** Ask an agent to follow the
[SSH pairing recipe](../../recipes/federation-pairing/README.md). Just name
the machines and agents that should be able to communicate.

## Connect a monitor

Suppose `monitor` can SSH into `primary`. Both machines run the same checkout
of this repository with dependencies installed (`npm ci` at the root), Node
22.19 or later, and OpenSSL. Use the matching Agentic Team and durable inbox
from that checkout, not an older published version. Reload existing Pi sessions
when idle before enabling remote traffic. The gateway is a separate program,
not a Pi extension.

Run these commands as the account running the agents, from the repository root.
If you use `PI_TEAM_DIR`, give the gateway and Pi the same value. On **each** side:

```sh
fed="$PWD/packages/pi-team-federation/bin/pi-team-federation.mjs"
dir="${PI_TEAM_DIR:-$HOME/.pi/agentic-team}/federation"
```

1. On `primary` run `"$fed" init primary`. On `monitor` run `"$fed" init monitor`.
   This creates a private directory, a starter `config.json`, and a two-year
   machine identity. Use the same name for a machine on every peer: it must
   match its certificate. `init` refuses to overwrite an existing directory.
2. Exchange **only `public.crt`**, over an authenticated channel. For example,
   with the default directory on `primary`, run both commands on `monitor`
   after verifying the SSH host identity:

   ```sh
   scp primary:.pi/agentic-team/federation/public.crt "$dir/peers/primary.crt"
   scp "$dir/public.crt" primary:.pi/agentic-team/federation/peers/monitor.crt
   ```

   Never transfer `private.key`. Don't overwrite an existing pin without
   verifying the change. A forwarded port alone does not establish trust.
3. For link monitoring alone no agent needs to be exposed. Use the following
   `config.json` files. Set ACLs below if you want messaging as well.

On `primary`:

```json
{
  "name": "primary",
  "listen": "127.0.0.1:9876",
  "peers": { "monitor": { "allow": [] } }
}
```

On `monitor`:

```json
{
  "name": "monitor",
  "peers": { "primary": { "connect": "127.0.0.1:9876", "allow": [] } }
}
```

On each machine run `"$fed" validate`, then `"$fed" serve` in the foreground.
In another terminal on `monitor`:

```sh
ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=10 -o ServerAliveCountMax=3 \
  -L 127.0.0.1:9876:127.0.0.1:9876 primary
```

Run `"$fed" status` on either side. Each should see the other as `online`.
If that local port is busy, change the **first** port in the SSH command and
`connect` on the monitor. All endpoints must be IPv4 loopback. Each pair needs
one dialer and one listener. A listener can serve several direct peers.
If both sides set `connect` for each other, neither accepts the connection.
`validate` catches a listener with no incoming peers, but cannot read the other
machine's configuration.

For unattended use, supervise both gateways and the SSH forward separately,
including after reboots. The gateway will reconnect when the tunnel returns;
it does not launch SSH or restart a failed tunnel. Reconnect delays grow from
1 to 30 seconds. Use a **forwarding-only** SSH identity, not a general login.
On the SSH server restrict that identity to local forwarding to `127.0.0.1:9876`
only, with no shell, commands, remote forwarding, agent forwarding or PTY.
For OpenSSH, a dedicated account with `MaxSessions 0`, `AllowTcpForwarding local`,
`PermitOpen 127.0.0.1:9876` and `AllowStreamLocalForwarding no` is one approach.
Keep host verification on and use `-o BatchMode=yes` for unattended SSH.

**Restart the gateway after configuration or certificate changes.** Editing an
ACL does not revoke access until restart, even if Pi already shows a different
peer list. For immediate revocation, stop that gateway first. Local team
operations continue without it.

### Diagnose connection failures

- `status` shows `last_error` while a link is down. Check both ends. For
  example, `connection refused` suggests checking the forward and listener;
  `waiting for incoming connection` means no authenticated dialer has arrived.
  **Use `status` or `check` for current state**, not the last log line. The
  gateway limits repeated events to once per 30 seconds, so a quick reconnect
  can go unlogged. Unauthenticated attempts are not attributed to a peer.
- `validate` stops at the first error. Fix it and rerun until validation passes
  and lists certificate expiry dates. Plan replacement before the two-year
  expiry. An invalid peer certificate disables
  that peer in `serve` without disabling healthy links. Fix the named file,
  validate and restart. A bad local identity or invalid ACL prevents startup.
  Never accept a replacement pin solely to clear an error.

## Detect an outage

Run `"$fed" check primary` on `monitor`. Exit codes:

| Exit | Meaning |
| --- | --- |
| 0 | Authenticated link up |
| 1 | Configured peer disconnected |
| 2 | Unknown or disabled peer, local gateway unavailable or local setup failure |

The gateway pings every five seconds and drops a silent connection after
roughly 10–15 seconds. A disconnected peer could mean a power failure, network
problem, expired certificate, failed tunnel or stopped gateway. **It is not
proof that the host lost power.** A connected gateway is not proof that Pi,
Team Console or any workload is healthy.

For an agent on `monitor`, use [Watch](../pi-watch/README.md) with a poll
such as the following, every 30 seconds. Substitute the absolute path to the
CLI. It reports the first failure and subsequent changes, not every poll.
Arrange a human notification route on the monitor that does not depend on
`primary`. This poll observes current state and can miss brief outages.

```sh
fed=/absolute/path/to/packages/pi-team-federation/bin/pi-team-federation.mjs
if "$fed" check primary >/dev/null; then state=online
else
  case $? in
    1) state=disconnected ;;
    *) state=monitor-error ;;
  esac
fi
previous=$(cat "$WATCH_STATE/primary" 2>/dev/null || echo online)
if [ "$previous" = "$state" ]; then exit 0; fi
printf '%s\n' "$state" > "$WATCH_STATE/primary" || exit 2
printf 'primary link: %s -> %s\n' "$previous" "$state"
exit 1
```

## Give agents access

Use `team_get_self_uuid` or the local `team_search_agents` to find the actual
UUIDs on each side. In each peer entry, list the **local** agents you want to
expose to that machine:

```json
{ "expose": ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"] }
```

Every agent listed on one side can message every agent listed on the other,
including replies. Agents you don't list can't send or receive across. Missing
or empty means nobody. To add an agent, add its ID on its own machine and
restart that gateway.

Both machines must use `expose` for unlisted agents to be kept from sending,
because each gateway controls its own agents' outgoing messages.

### Choosing pairs instead

To allow only some pairs, replace `expose` with these two rules. A peer entry
can't mix the two forms.

- `allow`: **local recipients** this peer's agents can discover and contact.
  Missing or empty means nobody. A UUID grants access to that recipient from
  all agents on the peer. To narrow it, use `{ "from": ["…"], "to": "…" }`.
- `send`: optional extra restriction on **outgoing** discovery and messaging.
  Same format, with local senders and remote recipients. Omit to follow the
  other machine's grants; `[]` blocks all outbound contacts to this peer.

Example `monitor` entry in `primary`'s `peers`. Only the named monitor UUID
can contact the named primary UUID. For two-way messaging, configure the
reverse grant on `monitor`. Replies are checked too. `outbound_denied` means
this machine's rules forbid contact. `recipient_unavailable` deliberately does
not distinguish a remote refusal from a missing recipient.

```json
{
  "allow": [{
    "from": ["11111111-1111-4111-8111-111111111111"],
    "to": "22222222-2222-4222-8222-222222222222"
  }]
}
```

Pair only machines you trust. Each gateway vouches for its own agents. Like
Agentic Team, the local socket and registry trust the OS account; agents running
as the same user are not sandboxed from each other. A paired machine can send
untrusted text that wakes authorized agents. A grant to send messages is not
permission to share protected data, execute commands or administer the peer.
Incoming senders cannot claim a local UUID, including an inactive or archived
one. Federation accepts display names up to 80 UTF-16 code units without
control characters or directional overrides. Rename an `invalid_sender_name`
locally. Remote `live` means the registered process appears to be running;
it does not check a tmux pane or guarantee that the agent will respond.

## Use the tools

```js
team_list_machines()
team_search_agents({ pattern: "ops", machine: "*" })
team_list_agents({ machine: "monitor" })
team_send_message({ machine: "monitor", to: "11111111-1111-4111-8111-111111111111", text: "Check the link." })
team_message_status({ machine: "monitor", message_id: "<returned-uuid>" })
```

Use the `machine` and `agent_id` from discovery. Names can include `/`; they
are never parsed as addresses. The recipient uses the ordinary `team_reply`
with `reply_to` and `text`. For `delivery: "reference"`, only the notification
omits the body; the full message still travels to the receiving machine.

- `persisted: true` means the destination synced the message to its inbox, not
  that the agent saw it. A stopped registered recipient can read it later.
- `persisted: false` means the initial send did not deliver. No retry ID is
  needed. Correct the problem and send normally. There is no automatic resend
  or queue for a disconnected machine.
- `persisted: null` means the outcome is uncertain. Check status. To retry,
  repeat the same call with `retry_of` set to the returned `message_id`. A
  failed retry cannot tell you whether the original arrived. `unknown_retry_id`
  means the local gateway has no record of that ID. Do not send a new message
  unless you know the original was not stored.
- `read: null` means unknown. Check `error`: for example, `gateway_unavailable`
  is local, `peer_offline` is a disconnected link, and `receipt_unavailable`
  means the remote inbox could not confirm the receipt.

`routes.db` stores message IDs, machine and agent identities, sender names,
times and content digests for retries, replies and status. Message bodies and
read receipts stay in the normal destination inbox. Protect this state and
back it up with the identity and inbox. A replacement certificate is a new peer
identity: old routes do not transfer. No transitive routing, remote broadcasts,
remote Worklist assignment, terminal or session control. See
[ADR 0005](../../docs/adr/0005-agent-federation.md).
