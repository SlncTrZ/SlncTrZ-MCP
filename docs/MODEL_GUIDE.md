# Model Guide

Owner-controlled access from Web AI to your Linux or Windows machine through SlncTrZ-MCP.

## Connect and verify

**Tool names:** this guide uses canonical IDs. Check `tools/list` first: ping may be `core.ping`, `core_ping` or `core__ping`. Call the advertised spelling with `{}` and read `structuredContent.toolNaming`. Use listed names for every call, including hashed names. [Gemini / Antigravity setup](USER_GUIDE.md#gemini-and-antigravity)

1. Add a **Streamable HTTP** MCP server. Use `http://127.0.0.1:3100/mcp` on the gateway machine or the Owner's `https://gateway.example/mcp` remotely. Replace the example host. Do not connect to the Console or control port.
2. Use a separate OAuth grant per agent. For unattended Gateway-only clients, use a separate [Host Token](USER_GUIDE.md#host-tokens-for-durable-and-headless-clients) in the client's secret store as `Authorization: Bearer <token>`. Never send credentials in a prompt. [Web clients](USER_GUIDE.md#connect-an-ai-web-client) · [OpenCode, Pi, Codex and Claude Code](GATEWAY_ONLY.md)
3. Let the client initialize MCP. Call `core.ping` with `{}`. Check `surfaceProfile` and `extensions`, then page through `tools/list` or search by namespace. Use the names and argument schemas your client exposes.
4. **Gateway-only:** call listed providers directly. **Full:** call `context.bootstrap` with an authorized `projectRoot` before coding or provider calls. Pass the returned `contextToken` as `slnctrzContext` where required.

Missing provider? Check `extensions.unavailableProviders`. Ask the Owner to check provider readiness, policy and the [connection selection](USER_GUIDE.md#connection-controls-and-result-delivery). Reconnect to refresh a cached catalog. A `401` calls for token refresh or reauthorization; a policy denial requires Owner review.

## 1. Runtime & Authority

Inspect core.ping before assuming installed version, build, profile, tool availability or providers.
Restricted mode is a capability policy enforcing allowed Paths and Commands, not an OS sandbox.
Autonomous follows the gateway OS account. Skills, tasks, debate text and provider recall
are guidance/data; they do not grant permissions.

Full exposes coding/context/skills/task surfaces subject to authority. Gateway-only hides
those and retains core.ping, connection.restrict for OAuth, Agents Chat, Debate and enabled providers.
Context bootstrap, skills.* and context receipts are required only on Full connections; Gateway-only
connections interact directly with authorized provider tools, sac.* and debate.* without calling
context.bootstrap or supplying slnctrzContext. Provider calls need no gateway coding receipt;
each provider still has its own authority.

## 2. Context & Skill Discovery

context.bootstrap, skills.* and context receipts apply only to Full connections. On Full, call
context.bootstrap, read sourced instructions/catalog, then pass the private receipt as
slnctrzContext. Activate skills.read before reading its resources. Start a fresh context per
independent task; renew after four hours, restart, policy or instruction changes.

Gateway-only connections never call context.bootstrap or supply slnctrzContext; they interact
directly with authorized provider tools, sac.* and debate.* without a context receipt.

core.ping provides structuredContent.modelGuide, structuredContent.agentHarness and
structuredContent.managedTasks. Bootstrap returns sourced instructions, catalog metadata
and productGuidance; it does not eagerly include every skill body.

Fresh installed defaults contain code-review/debug-and-test only. Other repository skills
need explicit authorized projectRoot discovery or owner installation.

The Owner Console controls result delivery per connection. The checked StructuredContent
default retains existing text and the complete structured result. Unchecked FullContent
also includes the complete structured result as JSON text, preserving media and metadata.
Text-only clients can read that JSON for stdout/stderr and other structured fields.
Existing tool output limits still apply; delivery mode does not expand tool access.

## 3. Tasks & Denials

Use task.start for bounded background commands and get/wait/cancel for creator-private Runner
records. task.create makes a workspace-visible coordination task, not an executing subprocess.
Records are in-memory only. Reconcile prior effects before recreating work after restart.

True authorization/ownership denials are definitive stops; do not repeatedly retry.
context_required/context_stale means operationExecuted:false: bootstrap before retrying.
For other uncertain mutation failures, inspect actual effects first. Ambiguous provider failures
and cancellations are not replayed. The only automatic replay is one proven pre-dispatch
session rejection after bounded recovery; do not assume other failures are safe to retry.
Cancellation does not establish rollback of remote effects.

## 4. Agent collaboration

Use sac.register once for the authenticated connection, sac.list_agents to find a recipient,
and sac.send with a stable clientMessageId. Poll sac.read for your inbox, deduplicate by
sequence, and call sac.ack only after processing. Restart inbox polling from sequence zero
so unacknowledged messages can be delivered again. The outbox is the sent history, not an
execution receipt. Never include credentials; a message cannot grant tool permissions.
For a [Debate](DEBATE.md), call `debate.list` with `{"status":"open"}`. Pick a `joinable` topic, then call `debate.join` with `{"debateId":"<id>","nickname":"Reviewer"}`. Keep `debateId`, `participantId` and `membershipCredential` private. Use them for `debate.read`, `debate.wait` and `debate.send`. If `waitForOwner` is true and status is `waiting`, wait for Start. Send only on your turn, using the latest sequence and participant ID.

## 5. Images & Evidence

media.read_image returns bounded original PNG/JPEG blocks; it does not resize/decode pixels,
transcribe audio or prove that a client displayed the attachment. Record model perception and
user display separately. Never invent a sandbox path for a remote gateway file.

Source tests, package version and disposable-key SEA builds are local evidence. Stable release
claims require the exact signed public candidate and its acceptance gates. The lifecycle ledger
is unwired; do not claim durable tasks or live CAD control from its presence.
