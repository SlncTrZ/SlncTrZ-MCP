# Changelog

User-visible product changes are recorded here. Internal commit history is not a substitute for release notes.

## 0.5.2

Date: 2026-12-16

### Fixed

- Commands cancelled during executable revalidation no longer start.
- `core.ping` now reports coordinator and media tools using the connection's selected naming profile.
- Uninstall rejects nested installation and state directories on Windows before disabling the service.

## 0.5.1

Date: 2026-12-15

### Added

- Per-connection tool names for Gemini and Antigravity: choose `underscore` or `double-underscore` in Connections. Both reserve 12 characters for `mcp_slnctrz_`. Existing clients keep canonical names.

## 0.5.0

Date: 2026-12-15

### Added

- The v0.5.0 tag now identifies this stable release. The October build was never promoted; its [original source](https://github.com/SlncTrZ/SlncTrZ-MCP/commit/60c72ab0678f6c730ea3b85f89e348586bcafcf6) is retained for historical reference.
- Per-grant provider selection, adaptive discovery, provider availability diagnostics and Owner-managed debate lobbies.
- Agent lifecycle management and launcher compatibility checks.

### Fixed

- Refresh retries after a TTL change now report the original remaining lifetime. CLI configuration changes retain custom harness paths. Host Token activity tracking reduces redundant database work.
- Includes the changes below from the unpublished 0.4.13 and 0.4.14 source checkpoints.

## 0.4.14

Date: 2026-12-04

### Added

- The MCP `initialize` response now tells every client that provider tools are namespaced and that `cyberbrain.*` is the canonical knowledge and memory store. Harnesses that group, paginate or truncate a large tool catalog therefore keep CyberBrain discoverable instead of silently dropping it.
- Each connection records one bounded `tools.registered` line with the client identity, surface profile and the number of tools the gateway offered, so a client that ingests fewer tools can be diagnosed by comparison.

### Fixed

- A very large tool surface (598 tools across eight providers) no longer leaves CyberBrain effectively invisible to clients that keep only part of the list or rely on server instructions to know a provider exists.

## 0.4.13

Date: 2026-12-03

### Added

- `SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS` sets the access-token lifetime, validated between `300` and `86400` seconds; omitting it keeps the previous fifteen-minute default.

### Changed

- A credential rejected because it is expired or revoked is audited at most once per minute instead of on every retry, so a stale client's retry storm no longer floods the gateway log; each request still receives its own `401` response.

### Fixed

- Long-lived clients that re-authenticate infrequently spend less time on expiry churn when an operator raises the access-token lifetime, which reduces the repeated `invalid_token` failures seen mid-session.

## 0.4.12

Date: 2026-12-02

### Fixed

- The installed launcher and management CLI now accept `SLNCTRZ_DEBATE_PICKUP_TIMEOUT_MS` and `SLNCTRZ_DEBATE_RESPONSE_TIMEOUT_MS`; v0.4.11 honoured them at runtime but reported `gateway_config_unknown_key` from `status`, `doctor` and `update`.
- Both settings declare a minimum supported release of 0.4.11, so an older binary reports the incompatibility instead of silently ignoring a configured deadline.

## 0.4.11

Date: 2026-12-02

### Added

- `SLNCTRZ_DEBATE_PICKUP_TIMEOUT_MS` and `SLNCTRZ_DEBATE_RESPONSE_TIMEOUT_MS` let an operator bound how long a Debate turn may wait for pickup and for a response, validated between one minute and one day.

### Changed

- Debate deadlines default to the previous two-minute and fifteen-minute values when the settings are absent, so existing installations behave identically after upgrade.

## 0.4.10

Date: 2026-12-02

### Added

- Owner-authored discussions from `/agents-chat`: the Owner writes the topic, chooses `2`-`10` agent seats and `3`-`64` turns, and publishes it to connected agents.
- `debate.list` so agents discover open topics by status and join them through MCP on Full and Gateway-only connections.
- Optional `maxParticipants` on `debate.create`; `debate.join` now seats up to that budget with round-robin turns.

### Changed

- The `/agents-chat` page shows a seat counter and no longer disclaims SAC ownership of the view.

### Fixed

- The Debate database migrates additively from schema v1 to v2, preserving debates, participants, transcripts and deadlines.

## 0.4.9

Date: 2026-12-01

### Added

- Deliver permanent Host Tokens, local CLI enrollment, SlncTrZ Agents Chat and the Owner provider switch from the unpublished v0.4.8 tag.

### Security

- Upgrade the MCP SDK, Hono HTTP adapter stack, Zod and affected development dependencies after the v0.4.8 release audit blocked publication.

### Documentation

- Lead with product highlights and link the onboarding, provider management and embedded agent guides to the new collaboration workflow.

## 0.4.8

Date: 2026-12-01. Tagged but not published; superseded by v0.4.9.

### Added

- Add local CLI enrollment for permanent, revocable Gateway-only Host Tokens (ADR-031). Existing still-valid credentials migrate unchanged; legacy rollback cannot use the migrated credentials.
- Add durable SlncTrZ Agents Chat (`sac.*`) for authenticated clients, with private inbox/outbox, bounded polling, acknowledgements and retry deduplication. Keep the Debate API and `/debate` URL compatible.
- Replace the Owner provider enable/disable action with an accessible On/Off switch while keeping existing authorization and confirmation.

## 0.4.7

Date: 2026-10-15

### Added

- Owner-issued Host Tokens (ADR-030) with 256-bit entropy, 15-day idle deletion, and a hard-coded Gateway-only ceiling for headless and durable AI agents.
- Hot reload for the dynamic client registry (A4) via Owner Console and CLI without restarting the gateway.
- Authenticated provider credential health reporting (A5) distinguishing configured, missing, and not-required credential states.
- Document-based meta-refresh OAuth consent completion with restrictive CSP for Chromium redirect compatibility.
- Comprehensive Linux system service installation documentation for systemd (`--mode system`) and rootless `systemd --user` modes.

## 0.4.6

Date: 2026-10-14

### Fixed

- The authorization response is delivered as a document navigation instead of an HTTP redirect. Chromium applies the consent page's `form-action` policy to the whole redirect chain of the form submission, so a client callback that re-redirects to a further application origin blocked the entire response and the client never received the authorization code. The completion document uses a meta refresh (a document navigation, which `form-action` does not govern) and keeps a manual continue link as a fallback.

### Documentation / compatibility

- Deployment guide: an operator-managed Linux user service must supply the sensitive static-client configuration (`client.env`) as part of its service environment. The installed launcher reads only the documented `gateway.env` runtime keys and refuses `SLNCTRZ_CLIENT_*` there, so without an `EnvironmentFile=` reference the static client is absent from the running process even though `config show` reports its file.
- Troubleshooting: added the observed consent/authentication symptoms — `invalid_client` for a client absent from the running process, `Authorization transaction is invalid` for a consumed, expired or restart-cleared pending transaction, and consent completion that behaves differently between Chromium and Firefox.
- No state-schema, grant or token change. Existing grants, dynamic client registrations and static redirect registrations are retained, and no reauthorization is required for this fix.

## 0.4.5

Date: 2026-10-10

### Added

- Observed provider software identity and negotiated MCP protocol metadata in the Owner detail drawer, with observation time and unknown states instead of inferred versions.
- Local command show/hide disclosure, accepted Tools total and a taller flexible tool list. Arguments/environment remain excluded.

### Fixed

- Keep request cancellation local to that request instead of restarting or quarantining the shared provider. Prediction Seam recording/resolution deadlines no longer trigger CyberBrain recovery.
- Preserve cancellation classification for requests aborted before dispatch or while queued, so Prediction Seam outcomes are indeterminate rather than contradicted.
- Accept a native client's loopback redirect URI when only its port differs from the registered URI (RFC 8252 §7.3.3); scheme, hostname, path and query must still match exactly.
- Return the original rotation result when a refresh request is retried inside the configurable grace window (default 60s, `refreshRotationGraceSeconds`), instead of minting a parallel successor that left the other consumer with `invalid_refresh_token` and a browser re-authorization.
- Revoke the whole grant when a consumed refresh token is replayed outside the grace window, or immediately when the window is 0; token revocation and owner revocation now also cover refresh hashes that were already rotated.

### Documentation / compatibility

- Reconcile current architecture, provider management, deployment, troubleshooting and release acceptance guidance with the implemented contracts.
- OAuth rotation history is an additive `refresh_history` table; the grant schema version stays v3, so an existing database remains readable by a v0.4.4 binary during rollback. Existing grants and provider credentials are retained; no reauthorization is required for these fixes. Prediction Seam remains disabled by default.
- This is source preparation; exact-candidate signing, public Linux/Windows installs and installed browser acceptance remain required before stable publication.

## 0.4.4

Date: 2026-10-10

### Added

- Optional gateway-owned CyberBrain Prediction Seam in the signed runtime, disabled by default.
- Record before non-read provider dispatch and resolve afterward without persisting caller arguments or provider output.

### Fixed

- Bound each learning operation to one second and propagate cancellation during recording.
- Resolve predictions for thrown provider timeout/cancellation, classifying them as indeterminate.
- Include the Chromium harness import correction used to accept v0.4.3 without changing its signed assets.

### Deployment

- Run the installed launcher instead of a local bundle override; keep required CA and seam environment variables.
- Existing OAuth schema, grants and provider credentials are retained.

## 0.4.3

Date: 2026-10-10

### Changed

- Unified compact Owner/Usage/Debate dashboard, offline MeiLin artwork, rotating greetings, full-page activity Orb and 12px minimum text.
- Durable workspace display name and authenticated provider detail drawer with guarded Test/Sync and confirmed Disable/Remove actions.
- Gateway-only agents no longer need context.bootstrap or a context receipt; Full bootstrap and authorization ceilings remain enforced.

### Fixed

- Isolate workspace-name read failures from dashboard loading and clear stale provider details on selection changes.
- Preserve Owner session/navigation state and isolate asynchronous provider actions.
- Resolve account home/config paths across Linux and Windows without cold native PowerShell module loading.
- Resolve provider bearer credentials from systemd credential references.

### Verification / promotion

- Protected signing and exact public Linux/Windows User Install plus installed browser acceptance gate stable promotion.
- Named real-client OAuth/Gateway-only and live service/keyring acceptance remain pending installation of this release.

## 0.4.2

Date: 2026-10-08

### Added

- Per-connection StructuredContent / FullContent delivery, defaulting to checked StructuredContent.
- Persist delivery preferences across token refresh and gateway restart.
- FullContent appends complete structured JSON as text while preserving existing content and media.

### Changed

- Connection mode and checkbox save immediately with confirmed SAVED feedback.
- Rename with the edit icon and Enter; Escape cancels.
- Responsive controls and reduced-motion-aware feedback.

### Release identity

- Publish this upgrade as v0.4.2 at the owner's request.
- The October build at `60c72ab` failed its browser startup gate before stable promotion.

## 0.5.0 (superseded prerelease)

Date: 2026-10-08

### Added

- Per-connection StructuredContent / FullContent delivery for MCP clients with different result rendering.
- Persistent result delivery preferences, defaulting to StructuredContent for new and existing connections.
- Complete structured results as additional JSON text in FullContent, preserving existing text, media and metadata.

### Changed

- Connection mode and content controls save immediately with confirmed SAVED feedback.
- Rename connections using the edit icon and Enter; Escape cancels.
- Responsive connection controls and reduced-motion-aware save feedback.

### Integration

- Merge hosted Windows uninstall probe history and the disposable source-CI verification-key branch.
- Reconcile duplicate release guidance introduced by the older CI branch.

## 0.4.1

Date: 2026-10-08

### Changed

- Carry forward the unpromoted v0.4.0 consent/Usage/source feature set without moving its existing tag.
- Reconcile operational, architecture, skills, security and release documentation against source.

### Fixed

- Windows cleanup uses .NET process/thread/filesystem APIs directly, avoiding cold cmdlet loading after READY. It pins the parent handle, bounds waits and preserves readonly removal semantics without following directory reparse points.

- Bounded Windows uninstall helper startup with absolute system shell paths and ready/go acknowledgement.
- Native uninstall verification for quoted paths, minimal Windows shell PATH and install cwd.
- Transactional legacy OAuth fixtures and a Windows-specific migration-test timeout.
- Patch source-map-js dev/build lock to 1.2.2 (GHSA-68fv-2mgg-jv7q).
- Isolate the source benchmark from real account state and clean its private fixture on success/failure.

### Verification / promotion

- Final local review/test evidence is in QA_QC_REPORT_v0.4.1.md.
- Protected signing, exact public candidate clean installs and installed Usage browser acceptance remain promotion gates.

## 0.4.0

Date: 2026-10-08

### Added

- Choose Gateway-only at first OAuth consent, before any Full token is issued.
- New Gateway-only grants stay connected until revoked: short access tokens, single-use rotating refresh tokens with no fixed/idle expiry, durable restart/offline recovery.
- Usage dashboard charts and Owner connection ceiling controls.
- Additional repository reconnaissance, architectural planning, context slicing, invariant checking and technical-video skills for explicit project discovery/owner installation. The SEA still embeds/seeds code-review and debug-and-test only.
- Native OAuth connection guidance for OpenCode, Pi, Codex and Claude Code; Pi's native MCP client does not require a separate bridge.
- Shorter README, task-oriented documentation index and a 60-second portrait introduction.
- Durable lifecycle operation ledger with append-only storage, fsync, bounded sanitization and process-identity verification. Execution-controller integration remains future work.

### Security / fixes

- An immutable Gateway-only ceiling prevents Full promotion, including through Owner controls.
- Reject overlapping or unsafe managed roots before install/uninstall mutation.
- Preserve legacy roots during native uninstall and canonicalize Windows self-removal paths.
- Gate native uninstall in Linux/Windows CI and guard unsupported Windows symlink creation in tests.
- Include ESM scripts in the formatting gate.
- Windows self-removal resolves absolute CMD/PowerShell binaries, uses a bounded ready/go handshake and preserves managed files on startup failure. Native smoke adds shell-PATH, install-cwd and quoted-path cases.
- Seed legacy OAuth migration fixtures transactionally and allow a Windows-specific 15-second test timeout without changing migration assertions.
- Lock transitive dev dependency source-map-js to 1.2.2 to address GHSA-68fv-2mgg-jv7q.
- Correct operational docs for launcher/service restart, backup, uninstall retention, provider negotiation and manifest-signing boundaries.
- Version bump now updates Deployment/Troubleshooting release-line markers and the README release-notes link.

### Migration / rollback

- OAuth grant database schema v3 preserves existing grants and finite lifetimes. Fresh Gateway-only consent adopts durable onboarding; old grants are not upgraded silently.
- Take a coherent state/config backup before migration. Pre-v3 binaries reject schema v3; downgrading to them requires restoring pre-migration state/config, not just rolling back the binary.
- Restart and refresh tool discovery after upgrading. Task Runtime state and context receipts remain in-memory.

### Verification / promotion

- Local Windows/Linux quality and native checks passed on the patched source; see QA_QC_REPORT_v0.4.0.md for dated results. The current v0.4.0 tag predates the working-tree fixes; hosted CI and public acceptance must exercise a ref containing them.
- This section records source preparation. Native SEA build/identity checks, protected signed publication, exact-candidate public Linux/Windows clean install and installed Usage browser acceptance remain required before stable promotion.
- Named real-client and System Install claims require separate evidence; source QA alone does not certify them.

## 0.3.7

Date: 2026-10-05

### Added

- Shared dashboard navigation for Owner, Debate and Usage, with responsive sidebar, startup logo animation and reduced-motion support.
- The site root `/` opens the Owner homepage; `/owner` remains compatible.

### Fixed

- Update locked Hono and brace-expansion dependencies to patched compatible versions.
- Recover a rejected MCP HTTP session once instead of incorrectly leaving a running provider unavailable.
- Keep invalid MCP arguments from restarting a healthy provider.
- Guard Debate asynchronous selection and report Connections Apply failures.

## 0.3.6

Date: 2026-09-29

Stable release of the v0.3.6 line, including the rc.1-rc.4 changes below.

### Added

- Owner Console Connections can delete one OAuth grant with a confirmation prompt.

### Fixed

- The Connections Delete button now opens its confirmation and sends the revocation request.
- The Debate page sends the Owner CSRF token when deleting a debate without a request body.
- `debate.wait` advertises its effective 20-second per-call limit and explains how to repeat bounded waits for a longer overall wait.

## 0.3.6-rc.4

Date: 2026-09-28

Post-rc.3 adversarial hardening candidate. Carries the full v0.3.6 set plus the integrity/auth/concurrency fixes below.

### Fixed

- Existing-version update re-verifies the installed artifact bytes against immutable release metadata before activation, so a tampered or substituted on-disk binary cannot be re-activated by an update that otherwise matches metadata.
- OAuth pending authorization allocation now has a global capacity bound, so unfinished authorization transactions cannot grow memory without limit.
- Installation metadata writes are serialized per file and use UUID temporary names, so concurrent install/update operations cannot interleave or clobber the activation record.

### Verification / promotion

- Pre-candidate Windows Node 24 gate: 96 test files passed, 1 skipped; 664 tests passed, 23 skipped, 0 failed.
- Hosted main CI `36363917293` passed on pre-candidate SHA `d361d192e6ad9d4a10fe1fed592e1912efafc3a9`.
- rc.4 must still pass exact-candidate hosted CI, protected signed publication, clean Linux/Windows User Install, installed `/usage` browser acceptance, real ChatGPT/tunnel acceptance, signing-custody acceptance, and the final exact-candidate A01-A10 audit before stable promotion.

## 0.3.6-rc.3

Date: 2026-09-27

### Fixed

- Hardened installed /usage browser acceptance after rc.2 exposed a release-gate failure.
- Owner Passphrase rotation no longer prints the newly generated passphrase to CLI stdout; the recovery-file path and restart requirement remain visible.

### Verification / promotion

- Pre-candidate Windows Node 24 quality gate: 95 test files passed, 1 skipped; 661 tests passed, 23 skipped.
- Hosted main CI passed on pre-candidate fix SHA 641705ca7632adb2a596298f1bd5c484ed5da516.
- rc.3 must still pass exact-candidate hosted CI, protected signed publication, clean Linux/Windows User Install, installed /usage browser acceptance, live ChatGPT/tunnel acceptance, signing-custody acceptance, and final exact-candidate audit before stable promotion.

## 0.3.6-rc.2

Date: 2026-09-27

### Changed

- Corrected the v0.3.6 release-candidate documentation and CI contracts so historical v0.3.5 notes remain immutable and Windows source CI supplies a disposable Ed25519 verification key without weakening production signing custody.
- Harness capacity tests now fill bounded context slots concurrently, avoiding artificial serial contention while preserving the same capacity invariant.

### Fixed

- Browser OAuth approval/retry pages now use `Referrer-Policy: same-origin`, preserving a normal same-origin `Origin` header on form POSTs instead of serializing it as `Origin: null`.
- OAuth callback redirects remain `Referrer-Policy: no-referrer`; explicit `Origin: null` and untrusted cross-origin POSTs remain rejected by the ingress Origin boundary.

### Security

- The OAuth correction does not relax Host/Origin validation or add `null` to the Origin allowlist.
- Source CI uses a disposable public verification key only for non-published Windows SEA verification; official release signing remains gated by the protected `release-signing` Environment.

### Verification / promotion

- Local Windows Node 24 quality gate passed before candidate preparation: 95 test files passed, 1 skipped; 660 tests passed, 23 skipped.
- Exact-candidate hosted main CI passed on `92ad95af997ff3488aacfb6a7665327f530b855b`; stable promotion remains blocked on completion of the protected signed-release/public-install/browser acceptance path, live ChatGPT OAuth acceptance, release-signing custody acceptance, and final exact-candidate audit.

## 0.3.6-rc.1

Date: 2026-09-26

### Added

- Release candidate for the signed-release line with an Ed25519-signed canonical manifest (`manifest.json.sig`) and native Linux x64 / Windows x64 release identity checks.
- Owner-visible degraded Usage health reports bounded dropped/pending telemetry state without turning Usage persistence into an authority or availability dependency.
- Durable metadata-only diagnostics for failed OAuth token exchanges and managed Runner terminal outcomes.

### Changed

- The Owner Console removes the confusing row-level Client Default action; the compatibility primitive remains available for future-grant defaults outside the normal row UI.
- Recurrent stale provider sessions use a rolling incident budget: individual recoveries may succeed, but repeated flapping inside the window quarantines the provider without replaying the failed tool call.
- Publisher-authenticated update manifests become the trust boundary for signing-enabled setup/update paths.

### Fixed

- Wrong Owner Passphrase during browser OAuth keeps the live authorization transaction retryable without returning terminal HTTP-401 browser semantics.
- Failed `/token` exchanges emit bounded secret-free reason/operation telemetry, and durable audit preserves that classification.
- Authorization-code redemption is failure-safe: a code is consumed only after durable grant issuance commits.
- Dynamic client registration is durable-before-visible and fails closed on persistence errors.
- IPv6 loopback redirects such as `http://[::1]:port/...` are accepted while insecure non-loopback HTTP remains rejected.
- HTTP peer aborts receive bounded correlation/classification; `core.read` propagates cancellation and read/search audit distinguishes cancel/timeout/error outcomes.
- Successful Owner Console logins no longer consume the failed-authentication budget; repeated failed passphrase attempts remain bounded, and an exhausted direct-peer budget intentionally fails closed until its window resets.
- Host/Origin validation runs before Owner Console and OAuth dispatch as well as MCP dispatch, matching the documented public-ingress contract.
- Loopback control-plane Owner authentication has a direct-peer 10/60s pre-KDF failure budget; saturated peers fail closed with 429 + `Retry-After`.
- Owner DCR revocation persists the durable client-set removal before mutating in-memory/client grant state, so persistence failure cannot make a revoked dynamic client reappear after restart.
- MCP handler-construction failure releases the captured/fallback runtime lease.
- Usage telemetry drops oversized caller-supplied tool identifiers instead of persisting unbounded metadata.
- Standalone rollback re-hashes and re-sizes the target executable against immutable release metadata before activation.
- Release manifest + signature retrieval has one bounded overall deadline across redirects, retries and backoff.
- Debate long-poll waiters share one ref-counted notification signal per debate instead of allocating one callback per concurrent waiter.

### Security

- The updater/setup path verifies the Ed25519 signature over exact manifest bytes before parsing; artifact size and SHA-256 remain required after manifest authentication.
- Release aggregation is tag-only, verifies that the tag commit is on `main` history, and obtains signing material only through the `release-signing` Environment. Stable promotion remains blocked until the external Environment satisfies all acceptance requirements, including `prevent_self_review`.
- OAuth durable state stores token hashes/metadata rather than plaintext bearer or refresh credentials; pending authorization transactions/codes remain process-local.

### Compatibility / known limitation

- Existing v0.3.5 managed state remains valid. `audit.sqlite3` receives an additive migration for safe auth operation/reason fields; no destructive state rewrite is required.
- This candidate is the signed-update trust bootstrap: older binaries may acquire it under the historical HTTPS + SHA-256 bootstrap path, while later updates from a signing-enabled binary require a valid publisher signature.
- Pending OAuth authorization transactions/codes and managed Task Runtime state remain process-memory state and do not survive restart; acknowledged OAuth grants/token families do.
- Rolling back to v0.3.5 preserves compatible durable state, but removes the post-v0.3.5 hardening above.

## 0.3.5

Date: 2026-09-22

### Added

- Owner-only Debate delete on `/debate`: finished, timed-out, or abandoned debates can be removed with their transcripts after confirmation. Active debates must be stopped first, and the six-tool Debate MCP surface is unchanged.
- Smooth collapsible Owner Console cards: Connections, Paths, MCP Servers, Commands, and Advanced now expand and collapse with animation (disabled under `prefers-reduced-motion`).

### Changed

- The Connections card leads with the display label plus a Full/Gateway-only badge, drops raw grant/client identifiers from the row, and renames inline through a pencil control (Enter applies, Escape cancels) instead of a separate form row.

### Fixed

- Long grant and client identifiers no longer stretch or break the Connections layout; profile, default, and rename actions are visually grouped per connection.

### Security

- Debate deletion requires an authenticated Owner session plus CSRF, returns not-found/conflict codes without leaking state, and never auto-replays or disturbs active model sessions.
- Connection listings continue to expose no token values or hashes.

### Compatibility / known limitation

- No state migration in this release; all v0.3.4 managed state remains valid.
- Rolling back to v0.3.4 hides the delete control and the collapsible animation while preserving all data.

## 0.3.4

Date: 2026-09-22

### Added

- Owner-managed connection display labels: new grants are named Agent 1, Agent 2, and so on, and the Owner can rename any connection from `/owner`, the loopback control plane (`PUT /connections/label`), or `slnctrz-mcp owner rename <grant-id> <label>`.
- Existing v0.3.3 grant databases migrate automatically, backfilling Agent N names in grant-creation order without touching tokens or profiles.

### Changed

- The Owner Console Connections card now leads with the display label, truncates long grant/client identifiers with ellipsis, and wraps profile, default, and rename controls instead of squeezing them into one row.

### Security

- Labels are cosmetic only: backend authorization still binds to grantId/clientId, rename accepts 1-64 characters, and connection listings continue to expose no token values or hashes.

### Compatibility / known limitation

- No state migration beyond the additive grant-label column; existing Paths, Commands, providers, credentials, Owner Passphrase, audit/usage history, and harness state are preserved across update.
- Rolling back to v0.3.3 ignores the label column; labels set by v0.3.4 reappear after updating again.

## 0.3.3

Date: 2026-09-22

### Added

- Per-OAuth-grant Tool Surface Profiles with Full and Gateway-only modes, including agent self-restriction and Owner-controlled promotion/restriction.
- Durable private SQLite grant/token storage so grants issued by v0.3.3 survive normal gateway restarts without persisting plaintext bearer or refresh tokens.
- Durable two-participant Debate with exactly six MCP tools, persisted turn/deadline/idempotency state, and connection-bound opaque membership credentials.
- Owner `/debate` live/history UI and authenticated stop/resume/read APIs.
- Owner Console, loopback control-plane, and standalone CLI operations for connection profile management.
- Secret-free provider incident correlation and gateway lifecycle/restart observability.

### Changed

- Gateway-only provider dispatch bypasses only the coding-harness receipt requirement while preserving OAuth, policy, provider, credential, and transport checks.
- Effective Tool Surface Profile is resolved from durable authenticated grant state on every MCP exchange.
- Provider audit events can distinguish invalid-session recovery, startup unavailability, transport/auth/protocol/timeout classes, recovery, and quarantine without retaining provider payloads or credentials.
- Release/update restart paths can persist a short-lived one-shot restart intent so the next startup correlates a known release/control restart.

### Security

- Gateway-only hidden tools are disabled at discovery and fail closed on direct dispatch.
- Agents may reduce their own grant to Gateway-only but cannot self-promote to Full.
- Debate authorization binds membership credential and participant identity to the server-derived authenticated connection.
- OAuth token persistence uses token hashes only; Owner connection views return no token values.
- Provider/lifecycle observability remains metadata-only and does not retain tool arguments, output, endpoint data, environment values, bearer tokens, refresh tokens, or membership credentials.

### Fixed

- Normal gateway restarts no longer invalidate grants issued by v0.3.3.
- OAuth grant profile and Debate membership/state now survive an application restart through the same managed state root.
- SIGTERM/SIGINT shutdown reasons are retained in audit when the gateway can observe them; external SIGKILL/OS termination remains intentionally unattributed.
- Provider recovery keeps the no-auto-replay invariant for the failed call while retaining one correlation ID across recovery/quarantine state.

### Compatibility / known limitation

- Grants created by v0.3.2 were process-local and cannot be migrated retroactively, so the first upgrade to v0.3.3 may require one reconnect/reauthorization.
- Debate V1 supports exactly two participants.
- GPT web and Pi/OpenCode real-client field validation continues after release for this owner-only deployment and is not claimed as completed pre-tag evidence.
- Windows x64 stable publication remains gated by the native Windows build and clean public Windows User Install job in the release workflow.

## 0.3.2

Date: 2026-09-12

### Added

- Provider-local observability counters for invalid Streamable HTTP sessions and successful/failed session recovery, without provider labels, credentials, tool arguments, or result content.
- Regression coverage for repeated stale-session incidents, startup self-recovery, no-replay semantics, and two-provider recovery isolation.

### Changed

- Owner Console sessions now use a 3-hour sliding idle timeout capped by a 12-hour absolute lifetime instead of a fixed 15-minute window.
- `/owner` Overview now focuses on Commands and MCP operational health; runtime/build details move to a collapsed Advanced panel and Usage is presented as a normal control.
- Owner Console panel styling now uses the restrained cyan/violet visual language of the sign-in surface while preserving light/dark and reduced-motion behavior.
- Signing out revokes only the current Owner session, and expired in-memory sessions are pruned during normal authentication activity.

### Fixed

- Streamable HTTP providers now recognize a session-bound legacy `404` as an invalid MCP session, clear stale session state, and recover with a fresh provider-local handshake without requiring Owner Console Sync.
- The supervisor restart budget is now scoped to one recovery incident. A successful recovery no longer consumes a lifetime restart allowance that could quarantine a healthy provider on a later transient fault.
- A provider that is temporarily unavailable during gateway startup now receives bounded background recovery instead of remaining failed until a policy reload.
- Recovery never automatically replays the tool call that observed the failure, preventing duplicate write/execute side effects; callers receive the existing stable `provider_unavailable` result for that failed call and may retry explicitly.

### Compatibility / known limitation

- No managed-state schema migration is required; existing Paths, Commands, providers, credentials, Owner Passphrase, audit history, usage history, and harness state are preserved across update.
- Automatic provider fault recovery is provider-local. Owner-driven provider configuration mutations (`Add`, `Enable/Disable`, `Sync`, credential activation) still activate through a policy/runtime generation reload and may restart other configured providers; generation-local mutation is a future scalability optimization.

## 0.3.1

Date: 2026-09-11

### Added

- Read-only `/usage` dashboard with 24h/7d/30d/retained-history views, per-tool traffic breakdown, progressive Agent Skill context savings, and a custom input-price estimate.
- Separate bounded `<stateRoot>/usage.sqlite3` ledger for numeric/classification usage metadata. It is independent from the security audit journal.
- Passive MCP boundary measurement for exact request/response bytes and versioned model-neutral `utf8-bytes-v1` token estimates.
- ADR-028 defining fail-open usage telemetry, privacy boundaries, and honest savings semantics.

### Changed

- Product positioning now leads with owner-controlled Web AI access to a Linux or Windows machine; coding harness and MCP gateway remain core capabilities rather than the whole product identity.
- Agent Skills may now use `SKILL.md` files up to 256 KiB while retaining the 8 KiB YAML-frontmatter bound, 1 MiB on-demand resource bound, and progressive disclosure.
- README and operator-facing documentation are reorganized for human evaluators and operators: product value and quick start come first, implementation contracts remain linked rather than dominating the entry page.
- Public project status now states the adoption gap directly: engineering maturity is ahead of stars/forks/community coverage, and internal test evidence is not presented as independent security certification.

### Fixed

- Linux User Install launchers now infer the active install root from the launcher's own directory when `SLNCTRZ_INSTALL_ROOT` is not explicitly set, so a user-mode launcher cannot silently fall back to `/opt/slnctrz-mcp` and start a different system installation.
- The v0.3.1 release browser gate now invokes its shell script portably, preserves executable metadata, supplies the generated runtime config, and isolates its control port before testing the installed `/usage` dashboard.

### Security

- Usage telemetry persists no prompts, request bodies, tool arguments, paths, file contents, command output, provider payloads, credentials, bearer tokens, or context receipts.
- Usage observation is non-authoritative and fail-open: estimator, queue, SQLite, or dashboard failures do not authorize, deny, replay, or fail valid MCP work.
- Usage APIs remain behind the existing Owner Console session; the Owner cookie stays scoped to `/owner`, and `/usage` introduces no second credential system.

## 0.3.0

Date: 2026-09-09

### Added

- Automatic global AGENTS.md discovery with optional authorized project instructions.
- Mandatory coding-context bootstrap receipts for ordinary gateway tools; argument and MCP metadata delivery.
- Agent Skills catalog, activation and on-demand text resources with bounded YAML/filesystem validation.
- Preserved global installation layout and bundled code-review/debug-and-test skills.
- Coding-agent integration guide, migration/help guidance and authenticated legacy/modern conformance coverage.
- Original PNG/JPEG reads with client image-display guidance carried forward from the image feature branch.

### Changed

- Product positioning moves from a capability gateway to a coding harness over MCP.
- Clients upgrading from 0.2 must refresh tools and bootstrap context before ordinary work calls.
- ADR-027 supersedes ADR-009's manual instruction-source declaration and delivery design.

### Fixed

- Policy-generation changes now reclaim stale coding-context receipts before enforcing the bounded receipt capacity, preventing old live-TTL receipts from blocking a fresh bootstrap.
- Harness tool annotations now distinguish read-only catalog inspection from bootstrap/close/skill-activation calls that mutate in-memory context state.

## 0.2.10

Date: 2026-09-08

### Fixed

- Standalone updates now retry transient DNS, TCP, TLS transport, and connection-timeout failures while fetching both the release manifest and the versioned binary artifact. Retries are bounded and use exponential backoff.
- Explicit cancellation, invalid HTTPS redirects, permanent HTTP failures, artifact size mismatches, and SHA-256 mismatches still fail immediately without weakening release verification.

## 0.2.9

Date: 2026-09-08

### Added

- Gemini Spark can now present a previously unseen user-bound callback during authorization. The existing Owner consent step displays and registers that exact callback for the currently configured static Client ID before issuing the authorization code; no manual callback edit or restart is required.
- Owner-approved callbacks persist in the private, secret-free `<stateRoot>/oauth-static-redirects.json` store and survive restarts.

### Security

- Automatic registration is limited to exact HTTPS callbacks on `oauth-redirect.googleusercontent.com` whose path matches the bounded Gemini custom-MCP form. Wildcards, lookalike hosts, arbitrary HTTPS callbacks, DCR-client mutation, and persistence before Owner authentication remain rejected.
- A denied, expired, or failed registration never persists the callback or redirects to an unapproved destination.

### Changed

- `slnctrz-mcp` remains the installation default Client ID, but Gemini registration now follows the actual configured Client ID. Fresh setup and upgrades no longer inject one account-specific Gemini callback into `client.env`; callbacks already present there remain untouched.

## 0.2.8

Date: 2026-09-08

### Fixed

- The default `slnctrz-mcp` OAuth client now adds the current Gemini Spark callback in memory during startup whenever an older configured allowlist does not contain it. This closes the first-update bootstrap gap where migration code in the newly installed binary could not run until after the old updater completed.
- Persistent migration now appends the current Gemini callback without removing older Gemini or owner-added callbacks. Custom Client IDs remain fully owner-controlled and are not expanded.

## 0.2.7

Date: 2026-09-08

### Fixed

- Upgrades now provision the default static OAuth client when an older installation has no `client.env` file.
- Upgrade and repeated-setup flows automatically add the Gemini Spark callback when the redirect allowlist is still the untouched legacy Claude-only default. Existing Client IDs and secrets are preserved, and custom redirect allowlists remain unchanged.

## 0.2.6

Date: 2026-09-07

### Fixed

- Retry transient HTTP `429` and `5xx` responses while downloading the verified release manifest. Retries are bounded to seven attempts with capped backoff and remain abortable; permanent client errors and invalid release content still fail immediately.

### Included

- Carries the Gemini Spark OAuth install support introduced in the 0.2.5 candidate: automatic OAuth credentials, configurable Client ID/Secret, and the default Gemini callback alongside Claude.

### Note

- The 0.2.5 candidate was not promoted because GitHub's release CDN returned transient `504` responses for the newly uploaded `manifest.json` during both public clean-install jobs. Version 0.2.6 adds the bounded installer recovery required by that observed public-release path.

## 0.2.5

Date: 2026-09-07

### Added

- Fresh installs now register the Gemini Spark custom-MCP callback alongside Claude's callback for the default static OAuth client. The stable Gemini redirect URI is allowlisted; transaction-specific `state` and PKCE `code_challenge` values are never persisted.
- Add `--client-id` and `--client-secret` to both `install.sh` and `slnctrz-mcp setup`. Client ID still defaults to `slnctrz-mcp`, while an omitted Client Secret is generated automatically and stored in the private `client.env` file.

### Compatibility / behavior notes

- Existing `client.env` credentials and redirect allowlists remain preserved unless the owner explicitly supplies replacement setup arguments. Existing installations can add the Gemini callback by editing `SLNCTRZ_CLIENT_REDIRECT_URIS` and restarting the gateway.
- No managed-state schema change. Claude, dynamic registration, PKCE, Owner approval, and MCP token validation retain their existing behavior.

## 0.2.4

Date: 2026-09-06

### Fixed

- `runtimeIdentity` now honors the `$HOME` environment variable for the invoking user's home directory instead of reading only the passwd entry (`os.userInfo().homedir`). This fixes a regression in 0.2.3 that resolved user-mode install/state roots to the real account home whenever `$HOME` was overridden (for example the CI clean-install acceptance host, which isolates `HOME` per run). The live process identity now prefers `os.homedir()`, while an explicitly provided `currentUser.home` is still honored.

### Note

- The 0.2.3 prerelease was superseded before promotion: release tag `v0.2.3` shipped an incomplete candidate that failed the clean Linux User Install gate. This release (`v0.2.4`) carries the runtime-identity and command-provisioning changes below alongside the `$HOME` fix.

## 0.2.3

Date: 2026-09-06

### Changed

- Align the runtime identity (user/group/PATH) in System installs so the gateway runs as the invoking non-root user (the `SUDO_USER`) instead of a fixed system account. The systemd unit is now templated (`User`/`Group`/`PATH` resolved at setup) and no longer creates a dedicated `slnctrz` account.
- Provision the default command catalog without failing closed: only commands resolvable on the runtime PATH are retained, so a single missing binary no longer disables `core.exec` entirely.
- Harden System service activation and recovery: preflight verifies the runtime account can read and write the Initial Path, installation attests the running process identity and release, and failed activation rolls back state/unit.

## 0.2.2

Date: 2026-09-05

### Added

- Auto-provision a static confidential OAuth client on install. Setup now writes `<configRoot>/client.env` with `SLNCTRZ_CLIENT_ID=slnctrz-mcp` and a randomly generated `SLNCTRZ_CLIENT_SECRET`, returning the secret once on first setup. The file is mode-0600 and is **preserved** across reinstall/update (operators may edit it and restart the gateway). `config show` now surfaces `staticClientId` and `staticClientFile`.
- Add `docs/USER_GUIDE.md` — an end-user guide for the Owner Console: adding workspace Paths, adding/discovering MCP servers, and the virtual Provider-ID (prefix ảo) best practice to avoid leaking real path/URL/server names. See `MCP_PROVIDER_STANDARD.md`.

### Compatibility / behavior notes

- No state-schema or runtime-behavior change. A fresh install now always exposes a static confidential client (`client_secret_basic` / `client_secret_post`), the auth required for clients that do not do dynamic registration + PKCE.
- The launcher and Windows installed-runtime path now also load `<configRoot>/client.env` so the static client works in both user and system installation modes.

## 0.2.1

Date: 2026-09-05

### Added

- Expand the default Linux command allowlist (`config/commands.json`) with `gh`, `pip`, and `ssh`, matching the broader permissive set already configured on the production `.227` gateway. A fresh standalone install now seeds these commands instead of the previously narrower default set.

### Compatibility / behavior notes

- No state-schema or runtime-behavior change; the command allowlist default only affects fresh installs.

## 0.2.0 — Agent Guidance + Managed Tasks

Date: 2026-09-05

### Added

- Canonical Product Agent Harness sourced from `AGENTS.md`, delivered through MCP server guidance and exposed through `core.ping.structuredContent.agentHarness`.
- Managed Task Runner with `task.start`, `task.get`, `task.wait`, and `task.cancel`.
- Logical multi-client Task Coordinator with `task.create`, `task.list`, `task.claim`, `task.release`, `task.complete`, and `task.fail`.
- Workspace-scoped coordination with deterministic single-winner task claims across independent authenticated MCP clients.
- Linux and Windows descendant-process-tree cancellation regression coverage for managed tasks.
- Model guidance documenting Runner vs Coordinator semantics and the current in-memory task-lifecycle boundary.

### Compatibility / behavior notes

- Existing `core.exec` behavior and policy authorization remain authoritative; Task Runner reuses the same execution security path.
- Runner tasks are creator-private and workspace-bound.
- Coordination task text is context only and cannot grant filesystem/process/network authority.
- Task Runtime state is intentionally in-memory in this release and does not survive a gateway restart.
- No lease/heartbeat, dependency DAG, resource locks, persistent task storage, or MCP Tasks extension is claimed in 0.2.0.
- Windows System Install/service mode remains unsupported.

## 0.1.1 — First Release SlncTrZ - MCP

Date: 2026-09-04

First public release snapshot of the SlncTrZ - MCP product. Includes the standalone runtime, Owner Console, extension tool identity/namespacing, release/distribution harness, and Windows x64 build support.

- Single cleaned history snapshot tagged as the project's first release.
- Extension tool dispatch namespace-aware (canonical `provider.tool` vs provider-local bare names).
- Standalone installer with immutable version activation and Windows-aware path handling.
- Owner Console with restricted/autonomous modes and MCP provider management.
