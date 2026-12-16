# Project Status

## v0.5.2 — 2026-12-16

See the [release notes](releases/v0.5.2.md) for command cancellation, tool naming and Windows uninstall fixes. Check the [GitHub release](https://github.com/SlncTrZ/SlncTrZ-MCP/releases/tag/v0.5.2) for publication status and assets.

## v0.5.1 — 2026-12-15

See the [release notes](releases/v0.5.1.md) for tool naming profiles and the [GitHub release](https://github.com/SlncTrZ/SlncTrZ-MCP/releases/tag/v0.5.1) for signed distribution artifacts.

## v0.4.9 live deployment checkpoint — 2026-12-01

At 16:42 (+07), the production gateway was restarted on the signed Linux x64 release `v0.4.9`. The authenticated control plane reported running build `b8cf24e458bfa35ab76105b77b256069ba095a52`, matching the installed artifact. Authenticated `core.ping` passed over the public HTTPS endpoint, Owner health reported **8/8 providers Ready**, and `/agents-chat` served the expected page. The chat state directory and database were created with private permissions. No live mailbox send or end-to-end agent exchange was exercised. These are dated deployment observations, not a continuous availability claim.

## v0.4.9 published and promoted to Latest — 2026-12-01

[v0.4.9](https://github.com/SlncTrZ/SlncTrZ-MCP/releases/tag/v0.4.9) was built from `b8cf24e458bfa35ab76105b77b256069ba095a52`. The [release workflow](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/46615749604) passed **13/13 jobs**, including production dependency audit, Linux/Windows native identity, signed manifest, public clean User Install on both targets and installed Chromium Usage acceptance. The [source CI](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/46614692475) passed **5/5 jobs**. Approval was recorded under the same GitHub account that pushed the tag, not as independent signing-custody evidence. Publication does not attest to deployment on a particular live gateway.

The [v0.4.8 release workflow](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/46612048865) stopped at the production dependency audit before signing or publication. Its original tag is retained and is not an installable release. The [v0.4.9 notes](releases/v0.4.9.md) describe the delivered features, dependency patches and migration.

## v0.4.8 source feature checkpoint — 2026-12-01

[ADR-031](adr/adr-031-permanent-host-tokens-and-agents-chat.md) adds permanent Host Tokens and local CLI enrollment. The Owner Console uses a per-provider switch and the new **SlncTrZ Agents Chat** dashboard label. [SAC inbox/outbox tools](AGENTS_CHAT.md) are available to both authenticated profiles without Telegram; existing Debate tools and its URL remain compatible. These changes are not part of the published v0.4.7 artifact.

Windows Node 24 source QA: 921 passed, 30 skipped; dashboard Chromium source acceptance: 87/87. [Feature commit CI](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/46601520192) passed 5/5, including Linux Node 22/24 and native Windows. The exact release commit, signing, public installs and installed browser gates are separate. See the [v0.4.8 notes](releases/v0.4.8.md).

## SlncTrZ-MCP v0.4.7 Released & Promoted to Latest — 2026-10-15

Official release `v0.4.7` was published and promoted to Latest by [release workflow 38669913467](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38669913467), release commit `dd1ad85e4b15f89e9d89510683f94e942e76285d`.

- **Shipped features:** Owner-issued Host Tokens (ADR-030) with 15-day idle deletion and hard-coded Gateway-only ceiling, Client Registry Hot Reload (A4), Provider Credential Health (A5), Meta-refresh OAuth consent completion for Chromium form-action compatibility, and full Linux systemd documentation.
- **Verification:** All 13 CI/release jobs passed (Node 22/24 release gates, Windows native gate, Linux/Windows SEA builds, multi-target Ed25519 signing, clean public Windows and Linux User Installs, and headless Chromium `/usage` browser acceptance).

## Client and Owner Console QA — 2026-10-14/15

Native Linux Chromium and Windows Chrome each passed **11/11 checks** against the real
QA backend: Host Token issue/list/reveal/dismiss/revoke, CSRF/scope denial, secret clearing,
audit retention, logout and Owner registry reload. A malformed registry returned 409 while
the previously registered client remained usable; a restored valid candidate reloaded.

Pi 1.2.0 on Windows passed two fresh Host Token MCP discovery processes with eight
authenticated requests. The bearer was referenced through an environment variable; the
QA token was revoked. Claude/Codex were not found on the checked Linux/Windows PATHs;
their acceptance remains UNVERIFIED, not failed.

OpenCode 2.0.28 on Linux passed real dynamic registration/PKCE/Owner consent through
both native API and native MCP CLI onboarding. In disposable client state, two fresh
server cycles reused the single OAuth grant without new consent. Expiring only the
server's access record produced successful refresh recovery, with one refresh-history row.
These fresh profiles used managed SQLite OAuth credentials and created no legacy
`mcp-auth.json`; the previously reported mixed-store defect was not reproduced here.

R-ACC-02 is **QA_VERIFIED / FIELD OPEN**. R-OAUTH-06 remains OPEN for existing/mixed-store
migration and affected field profiles. No production service or real credential was used.
A4 has native Console QA evidence; A5 remote credential validity remains OPEN.
No LLM was invoked, so configured model availability is unverified. Product source remains
unchanged from the recorded source fingerprint; no commit/push/release/deploy occurred.

## Native artifact/install QA — 2026-10-14

Linux and Windows each passed **18/18 native artifact/install checks** with an ephemeral
QA signing key and loopback HTTPS CA. Baseline was rebuilt from tag v0.4.5; the candidate
was built from the current uncommitted source. These are QA artifacts, not official releases.

Verified: clean User Install, signed CLI update, invalid signature/tampered bytes rejection,
activation preservation, identity/doctor, Host Token surface enforcement, restart/revoke/idle
deletion with separate audit, OAuth compatibility, rollback/re-upgrade and unchanged OAuth v3.
This supersedes the earlier installed-QA-unverified statement below for this exact QA scope.

Windows OpenCode native 1.19.0 passed two fresh MCP CLI cycles using a QA Host Token,
without OAuth/browser; eight authenticated requests were observed and the token was revoked.
Linux OpenCode 2.0.28 passed two fresh isolated foreground-server/API discovery cycles,
with eight authenticated requests and QA token revocation. Its 2.x configuration uses
`mcp.servers`; private server authentication was held only in memory. Earlier unsuccessful
client attempts are retained as UNVERIFIED, not counted as PASS. The configured model remained
`ag/gemini-3.8-flash-medium`; no LLM request or model substitution occurred.

Official publisher signing/CI/release, production field acceptance and existing OAuth
R-OAUTH-06/R-ACC-02 remain OPEN. No production install/service/credential was changed.

## ADR-030 / A3 + A4/A5 source verification — 2026-10-14

A3 is integrated in source: no fixed expiry; 15-day inactivity enforced during each
Host Token authentication; credential-row deletion with independent audit. HTTP `/mcp`
hard-caps `hst_` at Gateway-only/mcp:tools and preserves OAuth PKCE/refresh.
Owner Console + CSRF and authenticated loopback CLI support issue/list/revoke/delete.
One persistent companion Store is shared and closed after listener drain.

| Gate                                   | Result                                                 |
| -------------------------------------- | ------------------------------------------------------ |
| Native Linux .227 / Node 24.19.0       | 939 PASS / 12 SKIP / 0 FAIL                            |
| Native Windows .171 / Node 24.18.0     | 921 PASS / 30 SKIP / 0 FAIL                            |
| Typecheck / full ESLint / docs-check   | PASS on both OS                                        |
| Source and Linux QA mirror fingerprint | Exact byte match across 259 source/scripts/tests files |

Each OS passed 115 test files, with 1 skipped. Skip is not PASS.
A3 is **SOURCE + NATIVE_QA + OPENCODE_HOST_QA verified**, not CLOSED or shipped.
The native installed QA above covers signed test artifacts and Host Token reconnect;
official release, Pi/Claude/Codex and existing OAuth field reconnect remain unverified.

A4 explicit Owner registry reload is source-verified; invalid candidates retain the prior
registry and existing grants survive additions. It is an Owner action, not automatic watching.
A5 authenticated Owner health and credential-reference status are implemented. A5 remains
**SOURCE_PARTIAL**: configured/missing metadata does not certify remote expiry/auth validity.
R-OAUTH-06 and R-ACC-02 remain OPEN.

Canonical main HEAD remains `7af1fb2`; the implementation is uncommitted.
No production restart/deploy, release, credential mutation or model substitution occurred.
See [ADR-030](adr/adr-030-host-tokens.md) and [operating guide](USER_GUIDE.md#host-tokens-for-durable-and-headless-clients).

## Historical Store-only checkpoint — 2026-10-14 (superseded above)

This update supersedes the dated 2026-10-10 snapshot below; the older snapshot is retained as historical evidence.

- **Published:** v0.4.5 was published/promoted Latest by [release workflow 38428103630](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38428103630), tag commit `ae91c00`. A previous operational checkpoint confirmed deployment to host .227, doctor PASS and OAuth DB schema v3 with additive `refresh_history`. This paragraph is **not** a new live probe.
- **Source:** local `main` at `7af1fb2` when A3 work began; two untracked A3 files `src/auth/host-token-store.ts` and `tests/unit/host-token-store.test.ts`. Host Token Store is **not yet integrated** with the HTTP MCP bearer path or Owner Console. Isolated Linux QA: 4/4 targeted unit tests and TypeScript typecheck passed. Native Windows, end-to-end auth, installed SEA and release gates have **not** passed for A3.
- **ADR-030 decision:** owner-approved design for long-lived Host Tokens with **no fixed expiry**, **15 days of inactivity** measured by successful authenticated requests, credential-row deletion on revoke/inactivity, and a separate audit trail. This is a design/source checkpoint, **not a shipped feature**.
- **Open gaps:** A3 HTTP/owner integration and acceptance; A4 client-registry hot reload; A5 provider/credential health; OpenCode client credential-store behavior; two-reopen acceptance. No A3 commit, push, tag, release, deployment or production credential migration has been performed.

Snapshot: 2026-10-10, accumulating changes for a deferred v0.4.5 release. This is dated maintainer evidence, not a live installation status. Check `--build-info`, `status --json`, runtime `core.ping` and the published release before operational decisions.

## Source, release and runtime

- At the v0.4.7 checkpoint, the package version was 0.4.7; [those release notes](releases/v0.4.7.md) describe the original Host Tokens, Client Reload, Credential Health and Linux systemd documentation.
- Latest stable published release is [v0.4.7](https://github.com/SlncTrZ/SlncTrZ-MCP/releases/tag/v0.4.7), release commit `dd1ad85e4b15f89e9d89510683f94e942e76285d`. [Release run 38669913467](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38669913467) passed native builds/identity, protected signing, public Linux/Windows User Install, Chromium acceptance and promotion.
- Live Gateway-only reachability was checked; exact running build identity was not established by that probe. Source/release operations do not update or restart the live gateway.

## Completed source work

- Linux/Windows account home/config resolution, native Windows folder discovery and systemd provider credential-reference resolution.
- Owner session/navigation preservation and guarded provider actions.
- Unified compact dashboard, offline MeiLin artwork, workspace display name, provider drawer, navigation animation and full-page Orb.
- Gateway-only bootstrap/receipt exemption with Full guards and authorization ceilings preserved.
- Preference-read failures no longer block dashboard loading; provider switches immediately clear stale details.
- Retired introduction media/source bundle removed; branches and task worktrees cleaned after integration.
- Provider handshake name/software version, negotiated protocol and observation time captured for HTTP/STDIO; authenticated details read the newest captured observation without probing or substituting manifest versions.
- Local command show/hide disclosure, accepted Tools total and flexible tool-list height. Arguments/environment remain excluded; contract/schema metadata is not inferred.

## v0.4.3 historical source checkpoint

On the historical product baseline `03c8bc1d1c1d7d8b0e87535961b3e31171895acb`, Windows quality passed 846 tests with 29 explicit skips; Linux quality and developer build passed. Focused recovery regressions passed 59/59. Dashboard browser acceptance passed 79/79 on Linux source, Windows source and Windows native builds; Windows native session/navigation passed 39/39. Native/source dashboard HTML identity matched.

Local native artifacts used disposable verification keys and a preview build marker. They are development evidence, not official release assets. The signed workflow must rebuild and verify the exact release commit. Historical v0.4.1 evidence remains in [QA report](../QA_QC_REPORT_v0.4.1.md); earlier checkpoint details remain in Git history.

### Release preparation CI

The version/docs-only preparation commit `444edb3627bbe2d13aef7e0ce5d88e24eb215cab` passed Linux Node 22/24, license inventory and benchmark gates. Its Windows job passed 845 tests with 29 skips but timed out during minimal-environment AppData lookup. [Run 38019276911](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38019276911) records the failure. Fresh [CI 38019500045](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38019500045) passed all jobs on `6df67949bb303ae800e2e17ddcbea199bb9a640d`, which is the immutable v0.4.3 release commit. No test assertion or product deadline was relaxed.

## Remaining field acceptance

1. For a new deployment, back up coherent state/config and verify exact installed and running build identity after restart. The previous v0.4.7 deployment observation is not a current live check.
2. Record named real-client OAuth/Gateway-only consent, discovery, refresh, reconnect and revoke.
3. Verify live service/keyring credentials; use a disposable host for destructive service/uninstall fixtures.
4. Record independent signing-custody evidence where such a claim is made.

Windows System Install/service remains unsupported. Hosted clean User Install does not certify live service/keyring or named clients. Release and deployment remain separate operations.

## v0.4.3 public candidate checkpoint

[Original release run 38019726916](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38019726916) passed quality, both native builds/identities, protected manifest signing, candidate publication and both clean public User Installs. Installed Chromium acceptance failed before browser startup because the external test harness lacked its `spawn` import. Stable promotion was skipped.

The corrected harness and pinned public-acceptance recovery workflow are committed separately from the immutable release tag. The recovery verifies the original successful gates and unchanged six-asset digests, reruns both public installs and Chromium against the signed candidate, then promotes only after all pass. Product bytes and signing protection remain unchanged; see [release procedure](../RELEASE.md#v043-acceptance-harness-recovery).

## v0.4.3 historical stable completion

[v0.4.3](https://github.com/SlncTrZ/SlncTrZ-MCP/releases/tag/v0.4.3) became the public latest stable release at that checkpoint (not draft/prerelease). [Recovery run 38020258200](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38020258200) passed candidate integrity, clean public Linux/Windows User Install, installed Chromium Usage acceptance and stable promotion. All six public asset digests are unchanged from signed candidate publication.

Chromium verified Owner sign-in, non-empty tool/context savings, all four ranges and custom price calculation against the installed public binary. This does not claim named-client OAuth or live service/keyring acceptance. The production gateway has not been upgraded or restarted by this release operation.

## v0.4.4 historical preparation

Pi's Prediction Seam source commit `b5c4bd7878774134a13f1178381552608c2af136` is on main. Local service inspection found a factory-integration Node entrypoint while installed current.json identified signed v0.4.3; runtime core.ping remained v0.4.2/build unknown.

Four new regressions reproduced unbounded recording/resolution and missing outcome resolution for thrown provider timeout/cancellation. The focused Windows suite passed 17/17 after bounded, cancellable recording and finally-based resolution. Native Windows full source quality passed 862 tests with 29 skips plus typecheck/lint/format, docs and developer build. Release quality/public installation gates and live launcher cutover remain pending at this preparation checkpoint. Required CA and the seam flag will be retained; no credential rotation is requested.

The first v0.4.4 preparation [CI 38022927488](https://github.com/SlncTrZ/SlncTrZ-MCP/actions/runs/38022927488) passed Linux Node 22/24, license and performance gates but hit the existing Windows minimal-environment folder-lookup timeout (861 pass, 29 skip, one failure). Windows native process/ACL fixtures are now serialized to remove cross-file contention. Product lookup/request deadlines, test assertions and the test timeout remain unchanged; final CI must verify this ref before tagging.

## v0.4.5 cancellation fix

Review of v0.4.4 reproduced shared CyberBrain recovery caused by the learning deadline and incorrect contradicted assessments for pre-dispatch/queued cancellation. Fix `4b9a6b6094e214a849136ec2da43c31532785923` keeps cancellation request-local and preserves its classification without changing genuine fault recovery or product deadlines.

Before the fix, three supervisor regression assertions failed. Afterward, 43 focused tests passed; Windows Node 24.18.0 full quality passed 867 tests with 29 skips (109 files passed, one skipped), plus typecheck/lint/format, docs and developer build. Tests use the real supervisor for both learning deadlines and pre-dispatch MCP outcome classification. Hosted fix CI passed all five jobs.

Keep the seam disabled on v0.4.4 when avoiding the known restart defect. Updating the source version to v0.4.5 does not repair installed v0.4.4 bytes. The eventual release candidate still needs exact-ref CI, native identity, protected signing, public installs and installed-artifact Chromium acceptance; deployment remains separate.

## v0.4.5 provider metadata and drawer checkpoint

Implementation `919dc646dd09b16d6d2a1e8270066eb7a1798ee2` adds provider-reported handshake identity, protocol and observation time to the detail API/drawer, Local command disclosure, accepted tool total and a flexible list using available panel height. Metadata and successful-probe caches are process-local and can be stale; missing fields stay unknown. Reading details does not invoke providers. Command argv/env remain excluded, and no implicit help call infers contract/schema versions.

Local Windows Node 24 quality passed 871 tests with 29 skips (110 files passed, one skipped), plus typecheck/lint/format, docs and developer build. Headless Chromium using source Owner HTML and isolated API fixtures passed 83/83 checks, including version/count display, Local command reveal and removal of the 320px list cap. This is source UI evidence, not installed v0.4.5 or live-provider acceptance. Hosted CI on that exact implementation commit passed.

No v0.4.5 tag or signed assets have been published and no live gateway was deployed by this work. Keep accumulating fixes until the owner explicitly requests the official release.
