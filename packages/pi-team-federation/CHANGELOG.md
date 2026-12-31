# Pi Team Federation

## Unreleased

- Pair two machines over one SSH forward. Agents can discover authorized
  teammates, send messages, reply and check receipts in both directions.
- Monitor the connection from either machine with `check`. Use `status` to
  diagnose a failed connection and `validate` to check pairing and expiry.
- List a machine's agents once with `expose`: everyone listed on one side can
  talk to everyone listed on the other.
- Use matching Agentic Team and durable inbox versions on both sides. See
  the [setup guide](README.md) before enabling messages.
