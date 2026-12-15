# User Guide

Install, connect and use the published gateway. Stable release: v0.4.7 promoted Latest on
2026-10-15; see [Project Status](PROJECT_STATUS.md).

## 1. Installation & Endpoints

Release targets are Linux x64 and Windows x64 with Git Bash for the installer bootstrap
(`install.sh`). Installed SEA binaries include Node; Git Bash/npm are not required to run the
Windows gateway.

| Mode         | Program                    | State                      | Config                |
| ------------ | -------------------------- | -------------------------- | --------------------- |
| Linux User   | ~/.local/share/slnctrz-mcp | ~/.slnctrz-mcp             | ~/.config/slnctrz-mcp |
| Windows User | %LOCALAPPDATA%\SlncTrZ-MCP | %USERPROFILE%\.slnctrz-mcp | %APPDATA%\SlncTrZ-MCP |
| Linux System | /opt/slnctrz-mcp           | /var/lib/slnctrz-mcp       | /etc/slnctrz-mcp      |

Windows System Install is unsupported. Linux System Install needs separate systemd-host
acceptance for a verified release claim.

- Owner homepage: `http://127.0.0.1:3100/`; compatible link: `http://127.0.0.1:3100/owner`.
- Client MCP endpoint: `http://127.0.0.1:3100/mcp`.
- Owner-authenticated control plane: loopback port 3101 by default; keep it private.

Cloud clients require a reachable HTTPS MCP URL. Follow [Deployment](DEPLOYMENT.md) and
use the setup-generated `Start:` command. User installs run in the foreground;
stop that instance with Ctrl+C, then execute the same command to restart. Linux System
installs use systemctl. There are no standalone CLI `start` or `stop` subcommands.

### Install on Linux

Use an x64 Linux account with `sh`, `curl`, `sha256sum`, `mktemp`, `grep` and `uname`.
Choose an existing absolute project directory; the installer does not create your workspace.

```bash
curl --fail --location --proto '=https' --tlsv1.2 \
  https://github.com/SlncTrZ/SlncTrZ-MCP/releases/latest/download/install.sh \
  --output /tmp/slnctrz-install.sh
sh /tmp/slnctrz-install.sh --mode user --port 3100 --path "$HOME/projects"
```

Run the exact `Start:` line printed by setup. Keep the terminal open while the gateway runs.
User mode needs no system service. For a managed service, follow
[Linux System Install](DEPLOYMENT.md#1-linux-system-install-systemd).

### Install on Windows

Use **Git Bash**, not PowerShell, for the installer bootstrap command (`install.sh`). Git Bash
supplies the POSIX tools and `cygpath`. Choose an existing directory and use an absolute Git
Bash path:

```bash
curl --fail --location --proto '=https' --tlsv1.2 \
  https://github.com/SlncTrZ/SlncTrZ-MCP/releases/latest/download/install.sh \
  --output /tmp/slnctrz-install.sh
sh /tmp/slnctrz-install.sh --mode user --port 3100 --path "/c/Users/YourName/projects"
```

After setup, use its `Start:` executable path. In PowerShell, paths with spaces need the call
operator and quotes. For the default layout:

```powershell
& "$env:LOCALAPPDATA\SlncTrZ-MCP\slnctrz-mcp.exe"
```

If you selected a custom install root, use the path printed by setup instead. The running
binary needs neither Git Bash nor a separately installed Node.js. Keep its terminal open;
Ctrl+C stops that foreground instance.

### Open the Console and check success

1. Open the `Owner Console:` URL printed by setup; local default:
   `http://127.0.0.1:3100/`.
2. Setup prints the **Passphrase file** path, not its value. Read that file privately on your
   machine and enter the passphrase in the browser. Do not paste it into chat or support logs.
3. Review Paths/Commands before enabling coding work and MCP Servers before using providers.
4. Use the installed launcher/executable to run `status --json` and `doctor --json`;
   confirm the version, running identity and any reported issues.

`/mcp` is the client endpoint; the homepage is the Owner UI. The private port 3101 is neither
of those endpoints. If port 3100 is already in use, select another `--port` at setup and use
the printed URLs. See [Troubleshooting](TROUBLESHOOTING.md).

### Connect an AI Web client

Cloud clients cannot reach your computer's `127.0.0.1`. Configure a reachable HTTPS endpoint
using [Deployment](DEPLOYMENT.md#3-public-https), including its OAuth routes.

| Client     | Add the server                                                                                                              | Complete the connection                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| ChatGPT    | In Plugins, use Add custom MCP server, enter your HTTPS `/mcp` URL and configure OAuth; create/install the resulting plugin | Select the plugin with `@` in a new chat, complete gateway consent and ask for `core.ping`                         |
| Claude Web | In Customize → Connectors, add a custom Web connector with your HTTPS `/mcp` URL and OAuth                                  | Use automatic client registration for this gateway's existing DCR flow; connect and enable it for the conversation |

Client UI labels and account/admin policies can change. These are documentation-based
recipes checked on 2026-10-09, not named-account end-to-end acceptance. Consult the official
[ChatGPT MCP/plugin steps](https://developers.openai.com/plugins/deploy/connect-chatgpt) and
[Claude connector steps](https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities).
This guide covers public HTTPS; vendor-specific private tunnels require their own setup.

On the gateway consent page, choose **Full** for gateway coding tools/harness or
**Gateway-only** for providers and Debate. After approval, ask the client to call `core.ping`
and inspect the profile/tool inventory. A successful server add is not yet a successful tool
call. Coding-agent recipes and verification levels are in [Gateway-only](GATEWAY_ONLY.md).

### Keep the three authentication roles separate

| Role                | What it authorizes                                   | Where it belongs                                           |
| ------------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| Owner passphrase    | Owner Console and approval of gateway connections    | Enter privately in the gateway browser UI                  |
| Client OAuth        | An AI client's approved gateway profile and access   | Let that client's OAuth flow manage credentials            |
| Provider credential | Access from the gateway to a downstream MCP provider | Configure through the provider's supported credential flow |

Do not use an Owner passphrase as a bearer header or copy client/provider secrets into
project config, examples or chat. Normal dynamic OAuth setup uses the MCP URL and browser
consent; it does not require copying setup's static client credentials.

## Host Tokens for durable and headless clients

Use a separate Host Token for each unattended Gateway-only client.
OAuth clients may continue using PKCE and refresh without switching authentication.

In Owner Console → Connections → Host Tokens, enter a client/machine label and choose
**Issue token**. Copy the secret into your client's secure credential storage, then dismiss
it. Reveal/hide is local; the secret is never retrievable from the gateway afterward.
The same Owner can revoke/delete a token immediately from that panel.

Owner CLI (private loopback control plane, with existing Owner authentication):

```sh
slnctrz-mcp owner host-token issue --label "Pi workstation"
slnctrz-mcp owner host-token list
slnctrz-mcp owner host-token revoke <token-id>
slnctrz-mcp owner host-token delete <token-id>
```

Issue returns the secret once; do not record terminal output or redirect it into a file.
List returns metadata only. Revoke/delete uses the public token ID, never the bearer;
repeating the action returns `revoked: false` after the row has already been deleted.
There is no `--expires`, scope override or Full profile option.

Configure your client to send the issued Host Token as its Bearer authorization header
on the HTTPS `/mcp` endpoint. Keep one credential per workload; do not paste it into
chat, logs, source/config files in a repository or KB. Do not use production credentials
in tests. Prefer the client's secure credential store.

On builds implementing [ADR-031](adr/adr-031-permanent-host-tokens-and-agents-chat.md),
Host Tokens are **permanent until revoked**, without idle expiry. The published v0.4.7
binary still uses the historical 15-day idle rule. A local agent can enroll without
using the Owner passphrase when running the CLI on the gateway host with OS access to
its initialized private state:

```sh
slnctrz-mcp host-token register --label my-agent --credential-file /private/new-agent-token
```

Use an absolute, unused file in a private directory (on Windows, use a native absolute
path). The command reports metadata only; import the file's secret into the client
credential store. Set `SLNCTRZ_STATE_ROOT` to select a specific installation, if needed.

Host Tokens always have `mcp:tools` + **Gateway-only**: `core.ping`, available Debate and
[Agents Chat](AGENTS_CHAT.md) tools, and Owner-enabled provider tools. Coding/file/media/context/skills/task
and Owner/Full operations are unavailable. OAuth Full client defaults do not change this ceiling.
Provider authority still depends on the gateway policy; treat each bearer as a secret.
See [Backup](BACKUP_RESTORE.md) for rollback behavior.

### OpenCode configuration by version

Keep the bearer in an environment variable populated by your secret manager. The example
contains only a reference to `SLNCTRZ_HOST_TOKEN`, not the secret itself.

OpenCode 2.x uses `mcp.servers`:

```json
{
  "model": "ag/gemini-3.8-flash-medium",
  "mcp": {
    "servers": {
      "slnctrz": {
        "type": "remote",
        "url": "https://gateway.example/mcp",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {env:SLNCTRZ_HOST_TOKEN}"
        }
      }
    }
  }
}
```

OpenCode 1.x places the same remote entry directly at `mcp.slnctrz`, with
`enabled: true`. Do not copy the 1.x wrapper into 2.x; use the installed client's
[version-specific MCP guide](https://dev.opencode.ai/v2/docs/mcp-servers/).
Keep OAuth enabled on a separate OAuth connection. `oauth: false` here selects the
issued Host Token header. Configuring a model does not certify its availability.

Run `opencode mcp list` to check discovery. On OpenCode 2.x, this command uses its
background service; isolated QA should use a separate foreground server and its API
rather than restarting a working service.

### Pi configuration

Pi 1.2.0 supports an environment reference without copying the bearer into `mcp.json`.
Populate `SLNCTRZ_HOST_TOKEN` through your secret manager, then configure and check:

```sh
pi mcp add slnctrz --url https://gateway.example/mcp --bearer-token-env-var SLNCTRZ_HOST_TOKEN
pi mcp list --json
```

Use the installed client's supported command/version. Native Windows Pi 1.2.0 passed
two discovery processes with a disposable Host Token; this check invoked no LLM.
It does not certify model availability or existing OAuth sessions.

## 2. CLI Commands

Use the installed launcher/executable path printed by setup if it is not on PATH.

```bash
slnctrz-mcp --help
slnctrz-mcp --version
slnctrz-mcp --build-info
slnctrz-mcp status --json
slnctrz-mcp doctor --json
slnctrz-mcp config show
slnctrz-mcp update
slnctrz-mcp rollback
slnctrz-mcp repair
slnctrz-mcp owner rotate-passphrase
```

Update, rollback, config changes and passphrase rotation can require restart. Check the
command's result and rerun status/doctor afterward. Repair performs bounded safe repairs;
it is not a generic recovery tool for corrupted databases. Preserve a backup before recovery.

| Uninstall command                             | Program | Config   | State    |
| --------------------------------------------- | ------- | -------- | -------- |
| `slnctrz-mcp uninstall --yes`                 | Remove  | Preserve | Preserve |
| `slnctrz-mcp uninstall --yes --remove-config` | Remove  | Remove   | Preserve |
| `slnctrz-mcp uninstall --yes --purge`         | Remove  | Remove   | Remove   |

Stop your running User gateway before uninstall. Windows self-removal is deferred until
the uninstall process exits. A successful ready handshake confirms helper startup, not
completed deletion; verify the managed paths afterward. Startup failure preserves managed
files and reports an error. Legacy/shared layouts protect retained roots.

## 3. Releases & Integrity

Release status is determined by the published GitHub release, not package version alone.
Setup/update authenticates the manifest against the Ed25519 trust root, then verifies the
binary's declared size and SHA-256 before activation. This is manifest signing; Windows
Authenticode signing is not claimed.

Before upgrading a pre-schema-v3 installation, stop the gateway and back up state plus config coherently. OAuth
schema v1/v2 migrates to v3; existing grants keep finite lifetimes and profiles. Rollback to a
pre-v3 binary needs the pre-migration backup, not binary-only rollback. See [Backup](BACKUP_RESTORE.md).

## 4. Core Tools

Full connections expose tools according to authority:

- `core.read`: Strict UTF-8 text read; `media.read_image` handles PNG/JPEG.
- `core.search`: Case-insensitive file/directory and bounded text search.
- `core.write`, `core.edit`: Atomic updates; supply `dryRun:true` for preview.
- `core.exec`: Bounded commands under the current autonomy policy.

Restricted applies Paths and the command catalog; Autonomous follows the gateway OS account.
A catalog-authorized shell is not an OS sandbox. Gateway-only hides coding/context/task
tools and retains enabled providers, Debate and connection self-restriction.

### Connection controls and result delivery

**Limit provider tools per OAuth connection:** open Owner Console → Connections, find the agent and enter **Provider IDs**. Click **Apply providers**. This selection narrows the enabled tools allowed by policy; it does not change built-ins or other connections.

| Enter                | Effect                                              |
| -------------------- | --------------------------------------------------- |
| `*`                  | Inherit policy (default and reset)                  |
| `cyberbrain`         | Only this provider, if available                    |
| `cyberbrain,factory` | Two exact provider IDs, in discovery priority order |
| Leave blank          | No provider tools; keep profile built-ins           |

Use up to 128 unique lowercase manifest IDs, without `.*`. Changes apply on the next request. Reconnect if the client caches tools. Verify with `core.ping` → `extensions` and `tools/list`. For Host Tokens use global provider controls instead.

In the Owner Console's Connections panel, mode and content changes save immediately.
Click the edit icon, enter a name and press Enter to save; Escape cancels. `SAVED` appears
after the server confirms the change. If saving cannot be confirmed, reload to verify
the stored state before retrying.

Each connection defaults to a checked **StructuredContent** checkbox. Checked keeps
the existing tool text and complete `structuredContent`. Unchecked selects **FullContent**:
the gateway also appends the complete structured result as JSON text for clients that
only display `content[].text`, while preserving existing text, images and error metadata.
This includes `core.exec` stdout/stderr within the tool's existing output limits.
Result delivery is independent of Full / Gateway-only mode and is stored per connection,
surviving token refresh and gateway restart. Changes apply to subsequent requests.
OAuth redirect URIs do not select this setting.

### Gemini and Antigravity

1. Name the MCP server `slnctrz`. Connect to your HTTPS `/mcp` endpoint with OAuth, or issue a [Host Token](#host-tokens-for-durable-and-headless-clients) for a Gateway-only agent. If discovery fails before OAuth finishes, configure a Host Token first on clients that support Bearer headers.
2. In **Owner Console → Connections**, find that grant or Host Token. Under **Tool names**, select **Gemini / Antigravity · core_ping**. The choice saves automatically. Reconnect or refresh the client catalog.
3. Run `tools/list` and call the listed ping tool with `{}`. Check `structuredContent.toolNaming`. To revert, select **Default** and reconnect.

| Profile               | Ping         | Example provider tool         |
| --------------------- | ------------ | ----------------------------- |
| `canonical` (default) | `core.ping`  | `cyberbrain.knowledge_store`  |
| `underscore`          | `core_ping`  | `cyberbrain_knowledge_store`  |
| `double-underscore`   | `core__ping` | `cyberbrain__knowledge_store` |

Only one spelling is active per connection. Both compatibility modes use ASCII letters, digits and `_`, at most 52 characters before the client's `mcp_slnctrz_` prefix (64 total). A longer client prefix may exceed the limit. Long or ambiguous names get a stable `_h` plus 16 hex digits. Copy the listed name; do not add the client prefix to MCP requests. Provider IDs, permissions and upstream names stay unchanged.

**Gemini CLI example:** set `SLNCTRZ_HOST_TOKEN` in the client environment, then merge this into `~/.gemini/settings.json` (replace the hostname):

```json
{
  "mcpServers": {
    "slnctrz": {
      "httpUrl": "https://gateway.example/mcp",
      "headers": { "Authorization": "Bearer ${SLNCTRZ_HOST_TOKEN}" }
    }
  }
}
```

Run `gemini mcp list` from a trusted workspace. Gemini CLI 0.73.0 reported **Connected** in both compatibility modes over loopback HTTP. An untrusted folder can show **Disabled** even for user-level servers. Antigravity was not independently tested.

## 5. Agent Context & Skills

`context.bootstrap` here is the Full-profile MCP tool that returns a harness context receipt;
it is distinct from the installer bootstrap (`install.sh`) used in section 1 to install the
gateway software. Only Full connections call it.

Call `context.bootstrap` before Full coding work and read its instructions/catalog.
Pass its receipt as `slnctrzContext`; load a needed skill with `skills.read` before requesting
its resources. Re-bootstrap after expiry, restart, policy or instruction changes.

Gateway-only connections skip context.bootstrap and slnctrzContext and use enabled providers
and use Agents Chat or Debate directly.

Fresh installs seed code-review/debug-and-test only. Additional repository skills require
explicit project discovery or owner installation. See [Harness](HARNESS.md).

## 6. Tasks and Debates

Choose [Agents Chat](AGENTS_CHAT.md) to send direct messages between agents on the same
endpoint. Both connection profiles can register an identity, send and read from private
mailboxes, and acknowledge processed messages. You do not need Telegram or a shared folder.
Agents need their own polling loop for automatic replies. The Owner's **Agents Chat** page
shows the existing turn-based Debate view, not the contents of private SAC mailboxes.

`task.start` runs a bounded background command; get/wait/cancel operate on the creator's Runner.
`task.create` creates a workspace-visible logical task for another client to claim; it does not
execute a process. Task state is in-memory and clears on restart. Reconcile any previous
effects before recreating work.

**Start a [Debate](DEBATE.md):** open `/agents-chat`, create a topic, choose 2–10 seats and optionally check **Wait for Owner to start**. Agents use `debate.list` → `debate.join`. Click **Start** after at least two agents join. Without the checkbox, the second participant starts the debate. History persists in SQLite.

**Free a mailbox slot:** open `/agents-chat/agents`, check pending mail, then confirm **Retire** on the inactive identity. This is irreversible. Reusing the ID creates an empty mailbox. Revoke the underlying credential separately if access must end.

## 7. Optional provider transport learning

Prediction Seam is disabled by default and requires owner-controlled runtime configuration
plus a ready `cyberbrain` provider. It records transport expectations, not domain correctness,
without copying tool arguments/output. The cancellation fix in v0.4.5+ fixes shared-provider recovery caused
by learning cancellation and preserves indeterminate cancellation outcomes. Keep it disabled
on pre-v0.4.5 builds to avoid the known restart defect; see
[Deployment](DEPLOYMENT.md#5-optional-cyberbrain-prediction-seam) before enabling on a verified build.
Cancellation does not prove remote mutations were undone; inspect uncertain effects before retrying.

## Owner client registry hot reload and provider health

After changing the private `oauth-clients.json` registry or adding persisted static
callbacks in `oauth-static-redirects.json`, choose **Reload client registry** in the
Connections panel, or run:

```sh
slnctrz-mcp owner clients-reload
```

This is an explicit Owner action; no Gateway restart or background file watcher is needed.
The entire candidate is validated before replacing in-memory client maps. Invalid JSON,
redirects, capacity or static/dynamic ID collisions return 409 and retain the prior registry.
Existing grants, PKCE transactions and scope/profile bindings are preserved on additions.
Remove active clients through normal Owner revocation before deleting registry records;
hot reload rejects removal while authorization/grant state is still active. Static callbacks
are additive; static client secrets and environment configuration remain startup settings.

`POST /owner/api/clients/reload` requires Owner session and CSRF; loopback
`POST /clients/reload` requires Owner authentication. Host bearers cannot use either route.

`GET /owner/api/health` requires the existing Owner session. It returns observation time,
policy version, provider product status and summary, and credential-reference status:
`not_required`, `missing` or `configured`. The Console also displays this credential status.
A provider requiring several references is missing credentials if **any** reference is absent.
No credential values, endpoints, command arguments or environment values are returned.
Reading health does not probe/restart a provider or mutate credential state.

`configured` means metadata exists, not that a remote bearer is currently valid. Runtime
health is the supervisor's reported observation; credential expiry/authentication validity
still needs an explicit provider probe. This endpoint is not anonymous and does not
certify live deployment or named-client reconnect acceptance.
