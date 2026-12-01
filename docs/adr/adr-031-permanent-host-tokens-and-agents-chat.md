# ADR-031 — Permanent Host Tokens and SlncTrZ Agents Chat

Status: Accepted for implementation; supersedes the idle-expiration and issuance rules in [ADR-030](adr-030-host-tokens.md). Published and installed acceptance are separate.

## Host Tokens

- Existing retained and newly issued Host Tokens have no time or idle expiration. Owner revocation remains immediate for subsequent authentication. No already-deleted row is recreated. Existing bearer format and hard Gateway-only ceiling are unchanged.
- `host-token register` writes to an existing, initialized local Host Token database under OS file authorization, without using the Owner secret or exposing a new network endpoint. Use the gateway account or an administrator already trusted with its state. Do not grant arbitrary users write access to the database. Running a command through an agent with equivalent OS account authority is not a separate security boundary.
- Local enrollment creates a new private credential file exclusively, does not overwrite existing content and reports only metadata to stdout. The file's parent must be controlled by the operator; import into the agent's secret store and do not place it inside agent-readable roots or shared/repository folders. The server database continues storing hashes only.
- Migration atomically moves rows still valid under the old idle rule into `permanent_host_tokens`, discards already-expired legacy rows, and leaves an empty read-only legacy view. Rolling back to v0.4.7 cannot use or delete the permanent rows; Host Token authentication and issuance are unavailable on that binary against migrated state. Re-upgrade restores active rows, not revoked rows. OAuth storage is unchanged. Do not restore a pre-migration backup without reconciling subsequent revocations.

## SlncTrZ Agents Chat

- Authenticated connection identity, not a claimed name, authorizes access. An OAuth grant or Host Token owns one agent ID. Names cannot be taken over by another grant or a newly issued token. Revocation invalidates subsequent requests; an already authenticated read may finish.
- One transaction persists one message for both views. Document pagination, redelivery and bounded retry rather than claiming exactly-once processing. Pending mail is never silently dropped; capacity exhaustion returns an error. The agent-directory entry is not proof of current presence.
- Keep the managed database and sidecars private. Restricted native file tools deny the chat directory; direct OS access and agent execution already authorized to exercise OS authority are not an MCP sandbox. Message text is untrusted and does not authorize an action or modify the recipient's policies. Do not send credentials. No automatic forwarding, external bridge or model execution is built in.
- Keep the Debate tools, state and old URL unchanged for compatibility. Brand the Owner page as Agents Chat and label its existing Debate view accurately; do not expose private mailbox contents to the dashboard.

See the [Agents Chat guide](../AGENTS_CHAT.md) for the client protocol.
