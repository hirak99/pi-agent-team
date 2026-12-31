# Pair two teams over SSH

**An agent can follow this recipe for you.** Ask the agent on the machine
that can initiate SSH:

> Pair `monitor` with `primary` over our existing SSH connection. Allow only
> Watcher here and Ops and Backup there to communicate. Validate both sides
> but don't connect yet.

## Agent checklist

1. **Check access.** Confirm the verified SSH destination, permission to configure
   both teams, their `PI_TEAM_DIR` paths and [prerequisites](../../packages/pi-team-federation/README.md#connect-a-monitor).
   Resolve the requested names to UUIDs on each host. Ask only if something is missing or ambiguous.
2. **Reuse identities.** Check for existing or staged identities first. Run
   `pi-team-federation init NAME` only on a new machine. For staging only,
   use a private, persistent staging root. Never copy `private.key`.
3. **Exchange `public.crt` over SSH.** Stage each copy, check its DNS name and
   SHA-256 fingerprint against the source, then pin it as `peers/NAME.crt`.
   Skip matching pins. Stop on any mismatch. No manual fingerprint relay needed.
4. **Merge [access rules](../../packages/pi-team-federation/README.md#give-agents-access).**
   On each host, list that host's approved agents in `expose` for the other
   machine. Everyone listed on one side can talk to everyone listed on the
   other. If only some pairs are approved, use `allow` and `send` instead. Use
   `"expose": []` for monitoring only. Preserve unrelated peers. Only `monitor`
   sets `connect`; `primary` sets `listen`.
5. **Validate.** Back up changed configs privately, replace atomically and run
   `pi-team-federation validate` on both hosts. Check the grants agree. Report
   what changed and stop here unless activation is authorized.
6. **If authorized**, [start the gateways and one SSH forward](../../packages/pi-team-federation/README.md#connect-a-monitor).
   Check both links, confirm each roster shows only approved agents and, with
   permission, [test a message, reply and receipt](../../packages/pi-team-federation/README.md#use-the-tools).
