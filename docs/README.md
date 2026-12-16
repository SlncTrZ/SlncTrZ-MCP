# Documentation

**Agents:** [connect, verify and call tools](MODEL_GUIDE.md). **Owners:** [select providers per agent](USER_GUIDE.md#connection-controls-and-result-delivery) or [configure runtime settings](RUNTIME_SETTINGS.md).

| You need to…                                  | Read                                                                                                     |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Install and connect your first client         | [User Guide](USER_GUIDE.md)                                                                              |
| Connect a coding agent with native OAuth      | [Gateway-only](GATEWAY_ONLY.md)                                                                          |
| Set up HTTPS or a service                     | [Deployment](DEPLOYMENT.md)                                                                              |
| Connect agents through private mailboxes      | [SlncTrZ Agents Chat](AGENTS_CHAT.md)                                                                    |
| Run turn-based agent debates                  | [Debate](DEBATE.md)                                                                                      |
| Add a provider                                | [MCP Servers](../MCP_SERVERS.md)                                                                         |
| Add instructions or custom skills             | [Harness](HARNESS.md)                                                                                    |
| Integrate a Full coding harness               | [Coding Agents](CODING_AGENTS.md)                                                                        |
| Share an image with your agent                | [Images](IMAGES.md)                                                                                      |
| Diagnose a problem                            | [Troubleshooting](TROUBLESHOOTING.md)                                                                    |
| Preserve or restore your data                 | [Backup and Restore](BACKUP_RESTORE.md)                                                                  |
| Understand permissions                        | [Autonomy](AUTONOMY.md), [Security](../SECURITY.md), [Threat Model](THREAT_MODEL.md)                     |
| Develop the project                           | [Contributing](../CONTRIBUTING.md), [Engineering](../ENGINEERING.md), [Architecture](../ARCHITECTURE.md) |
| Check current source/release/runtime evidence | [Project Status](PROJECT_STATUS.md), [QA report](../QA_QC_REPORT_v0.4.1.md)                              |
| Review priorities                             | [Product Plan](../PLAN.md)                                                                               |
| Prepare a release                             | [Release Process](../RELEASE.md), [Acceptance](RELEASE_ACCEPTANCE.md)                                    |
| Inspect dependency origins                    | [Provenance](../PROVENANCE.md)                                                                           |
| Understand a past design decision             | [Architecture decisions](adr/README.md)                                                                  |
| Inspect lifecycle ledger wiring               | [Lifecycle Wiring](LIFECYCLE_WIRING.md)                                                                  |
| Give an agent operational guidance            | [Model Guide](MODEL_GUIDE.md)                                                                            |

[v0.5.2 notes](releases/v0.5.2.md) · [Gemini and Antigravity](USER_GUIDE.md#gemini-and-antigravity) · [Runtime settings](RUNTIME_SETTINGS.md) · [Debate lobbies](DEBATE.md) · [Agents Chat](AGENTS_CHAT.md).
Check [published releases](https://github.com/SlncTrZ/SlncTrZ-MCP/releases/latest) for availability. Start with the [OS installation steps](USER_GUIDE.md#1-installation--endpoints),
then [AI Web](USER_GUIDE.md#connect-an-ai-web-client) or [coding-agent recipes](GATEWAY_ONLY.md).
The [client evidence matrix](CODING_AGENTS.md#client-evidence-matrix) marks help checks and
documentation recipes separately from end-to-end acceptance.

Additional repository skills are not all embedded defaults; the lifecycle ledger is not
wired into live controllers.
See [Harness](HARNESS.md) and [Lifecycle Wiring](LIFECYCLE_WIRING.md).

Release notes and architecture decisions retain historical behavior. A note marked superseded
describes a past contract. Current guides identify unreleased changes explicitly; a source
implementation or automated test result alone does not establish installed-client support.
