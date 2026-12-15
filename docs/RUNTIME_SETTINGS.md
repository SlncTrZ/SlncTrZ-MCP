# Runtime Settings and Upgrade Compatibility

This guide describes managed runtime settings in `<configRoot>/gateway.env`, how
`config set` preserves them, and what `slnctrz-mcp doctor` checks when an installed
release or its managed launcher changes. See [Deployment](DEPLOYMENT.md) and
[Troubleshooting](TROUBLESHOOTING.md) for operational procedures, and
[Backup and Restore](BACKUP_RESTORE.md) for backup scope.

## Example: change OAuth lifetime and debate deadlines

Stop the gateway and back up its state and config. Edit the matching lines in `<configRoot>/gateway.env` (one entry per key, no quotes):

```dotenv
SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS=3600
SLNCTRZ_DEBATE_PICKUP_TIMEOUT_MS=120000
SLNCTRZ_DEBATE_RESPONSE_TIMEOUT_MS=900000
```

This gives newly issued access tokens one hour, agents two minutes to pick up a turn and fifteen minutes to answer. Existing access tokens keep their original expiry. After upgrading from v0.4.12, run `slnctrz-mcp doctor --json` with the new binary and use `slnctrz-mcp repair` if it reports a stale launcher. Restart, check `slnctrz-mcp status --json`, then call `core.ping` from the client.

## 1. Canonical Runtime Keys

The parser and writer share one canonical key order (`RUNTIME_ENV_KEY_ORDER` in
`src/standalone/runtime-env-file.ts`). The installed launcher
(`config/systemd/slnctrz-mcp-launcher.sh`) accepts the same key allowlist and exits
with status 70 for unknown keys. Static OAuth client keys (`SLNCTRZ_CLIENT_*`) belong
in `client.env`, never in `gateway.env`.

| Key                                  | Default when omitted                          | Validation / notes                                                                                     | Minimum release for rollback gate |
| ------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `SLNCTRZ_HOST`                       | `127.0.0.1`                                   | Listener host. A non-loopback host requires `SLNCTRZ_PUBLIC_URL`.                                      | —                                 |
| `SLNCTRZ_PORT`                       | `3100`                                        | Integer `1`–`65535`.                                                                                   | —                                 |
| `SLNCTRZ_PUBLIC_URL`                 | unset (local mode)                            | HTTPS URL ending at `/mcp`; adds its hostname to allowlists in public mode.                            | —                                 |
| `SLNCTRZ_OWNER_WEB_ENABLED`          | `true` in local mode, `false` with public URL | `true` or `false`.                                                                                     | —                                 |
| `SLNCTRZ_MAX_DYNAMIC_CLIENTS`        | `1024`                                        | Positive integer.                                                                                      | —                                 |
| `SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS`   | `900`                                         | Integer seconds `300`–`86400`.                                                                         | `0.4.13`                          |
| `SLNCTRZ_CONTROL_HOST`               | `127.0.0.1`                                   | Loopback literal: `127.0.0.1` or `::1`.                                                                | —                                 |
| `SLNCTRZ_CONTROL_PORT`               | `3101`                                        | Integer `0`–`65535`.                                                                                   | —                                 |
| `SLNCTRZ_TELEMETRY_ENABLED`          | `true`                                        | `true` or `false`.                                                                                     | —                                 |
| `SLNCTRZ_DEBATE_PICKUP_TIMEOUT_MS`   | `120000`                                      | Integer milliseconds `60000`–`86400000`.                                                               | `0.4.11`                          |
| `SLNCTRZ_DEBATE_RESPONSE_TIMEOUT_MS` | `900000`                                      | Integer milliseconds `60000`–`86400000`.                                                               | `0.4.11`                          |
| `SLNCTRZ_ALLOWED_HOSTS`              | public hostname plus loopback names           | Comma-separated host allowlist; must include the public hostname.                                      | —                                 |
| `SLNCTRZ_ALLOWED_ORIGINS`            | `SLNCTRZ_ALLOWED_HOSTS`                       | Comma-separated origin-host allowlist; must include the public hostname when Owner Console is enabled. | —                                 |
| `SLNCTRZ_STATE_ROOT`                 | OS user/system state root                     | Absolute path; setup and `config set` pin the managed state root.                                      | —                                 |
| `SLNCTRZ_HARNESS_ROOT`               | `<stateRoot>/harness`                         | Absolute path for global instructions and skills; preserve it in backups.                              | `0.3.0`                           |
| `SLNCTRZ_POLICY_FILE`                | `<stateRoot>/policy.json`                     | Optional absolute policy override.                                                                     | —                                 |

`SLNCTRZ_HARNESS_ROOT` is an advanced key: edit `gateway.env` directly while the
gateway is stopped, then run `status --json` and `doctor --json`. The supported
`config set` targets are `port`, `public-url`, `owner-console` and `host`; each update
atomically rewrites the canonical key set, so configured advanced keys such as
`SLNCTRZ_HARNESS_ROOT` survive the change.

## 2. Upgrade Compatibility Doctor

`doctor --json` is read-only and reports launcher/configuration compatibility before
update, rollback or restart. Each failing or warning item includes an `action`.
See [User Guide](USER_GUIDE.md) for the command surface.

### Launcher checks

| Code                           | Level | Meaning                                                                                                                                             | Actionable repair                                                                                                           |
| ------------------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `launcher_managed_ok`          | PASS  | Managed launcher matches the active release (POSIX script content and mode; native copy matches the active executable) and accepts configured keys. | None.                                                                                                                       |
| `launcher_missing`             | FAIL  | Managed launcher is absent from the install root.                                                                                                   | Run `slnctrz-mcp repair`, restart the gateway, rerun `doctor`.                                                              |
| `launcher_unsafe`              | FAIL  | Launcher path is a symlink or not a regular file.                                                                                                   | Run `slnctrz-mcp repair`, restart, rerun `doctor`.                                                                          |
| `launcher_managed_mismatch`    | FAIL  | Installed launcher differs from the launcher shipped with the active release (for example an old launcher left behind by `update`).                 | Run `slnctrz-mcp repair` to refresh the managed launcher, restart the gateway, rerun `doctor`.                              |
| `launcher_config_key_mismatch` | FAIL  | A key configured in `gateway.env` is not in the installed launcher's allowlist; the old launcher can exit with status 70.                           | Run `slnctrz-mcp repair` to refresh the launcher, or remove the listed keys from `gateway.env`; restart and rerun `doctor`. |
| `launcher_mode_mismatch`       | FAIL  | POSIX launcher mode is not `0755`.                                                                                                                  | Run `slnctrz-mcp repair` to restore mode, rerun `doctor`.                                                                   |
| `launcher_inspection_failed`   | FAIL  | Launcher could not be inspected (for example permission error).                                                                                     | Fix permissions on the install root or run `slnctrz-mcp repair`, rerun `doctor`.                                            |

`repair` is bounded: it refreshes the managed launcher from the active release (or the
active executable for native-copy platforms) but does not rewrite policy, provider,
command-catalog or Owner secret content.

### Settings and rollback checks

| Code                                  | Level | Meaning                                                                                                           | Actionable repair                                                                                                                               |
| ------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime_config_release_compatible`   | PASS  | Every configured key is supported by the active installed release.                                                | None.                                                                                                                                           |
| `runtime_config_release_incompatible` | FAIL  | A configured key declares a newer minimum release than the active binary; the gateway could reject or ignore it.  | Remove the listed key(s) from `gateway.env` or update to a release that supports them; rerun `doctor`.                                          |
| `rollback_config_compatible`          | PASS  | Configured keys are accepted by the recorded `previousVersion` rollback target.                                   | None.                                                                                                                                           |
| `rollback_config_incompatible`        | WARN  | `slnctrz-mcp rollback` will fail closed because a configured key requires a newer release than `previousVersion`. | Before rolling back, remove the listed key(s) from `gateway.env` while stopped, or remain on the active release; rerun `doctor` after rollback. |
| `rollback_target_unavailable`         | INFO  | No `previousVersion` is recorded, so rollback compatibility was not checked.                                      | Roll back only after installing a verified previous release and checking keys manually.                                                         |

`rollback` still fails closed before activation when a configured key is incompatible
with the target release. Doctor surfaces the same condition earlier with the exact
keys to remove.

## 3. Upgrade Path Example: v0.4.12 to v0.5.0

1. Stop the gateway and back up state, config and any custom `SLNCTRZ_HARNESS_ROOT`
   together (see [Backup and Restore](BACKUP_RESTORE.md)).
2. Run `slnctrz-mcp update` through the signed manifest, then restart using the
   installed launcher/service.
3. Run `slnctrz-mcp doctor --json`. `update` installs versioned executable files only;
   it does not replace the managed launcher outside the version directory. An
   installation upgraded from v0.4.12 can therefore report
   `launcher_managed_mismatch` and/or `launcher_config_key_mismatch`: the v0.4.12
   launcher does not accept `SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS` (introduced in
   v0.4.13) and predates the `SLNCTRZ_HARNESS_ROOT` launcher allowlist fix.
4. Run `slnctrz-mcp repair` to refresh the managed launcher, restart the gateway, and
   rerun `doctor --json` until launcher checks pass.
5. If `gateway.env` sets `SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS`, doctor reports
   `rollback_config_incompatible` for a rollback target of v0.4.12 because that key
   requires v0.4.13 or newer. Either remain on v0.5.0 or, before rolling back, stop the
   gateway and remove that key from `gateway.env`. `SLNCTRZ_HARNESS_ROOT` is compatible
   with v0.4.12 (minimum `0.3.0`) and is preserved by `config set`.

## 4. Related Persistence Notes

- Host Token authentication persists `lastUsedAt` lazily: the first use and changes at
  least 60 seconds apart are written immediately, while closer uses are debounced. The
  authentication result still reports the current observation, and every successful
  authentication writes a `used` audit event. Revocation deletes the credential
  immediately, writes a `revoked` audit event and cannot be undone by concurrent
  authentication.
- Host Token audit retention stays bounded by its configured row limit and prunes with
  amortized primary-key range deletes instead of an offset scan on every request;
  small limits retain the newest rows exactly, while large defaults may trim up to 63
  additional oldest rows during a prune pass.
