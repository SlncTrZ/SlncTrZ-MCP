/** Installed product status, diagnostics, configuration, update, recovery and uninstall.
 * Wing: standalone | Topic: coding-harness-integration | Updated: 2026-10-08 11:43
 */

import { ensureHarnessLayout } from "../context/provisioning.js";

import { randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { readRuntimeConfig } from "../app/config.js";
import { compileCommandCatalog, parseCommandAllowlist } from "../kernel/command-catalog.js";
import { loadPolicyDocument } from "../policy/policy-config.js";
import {
  ensureManagedStateLayout,
  managedStatePaths,
  resolveApplicationRoot,
  type ManagedStatePaths
} from "../owner/managed-state.js";
import { provisionDefaultCommandCatalog } from "../owner/command-catalog-provisioning.js";
import { createMcpProviderStore } from "../owner/mcp-provider-store.js";
import { DEFAULT_MAX_PERSISTED_AUDIT_ROWS } from "../observability/sqlite-audit.js";
import {
  DEFAULT_MAX_PERSISTED_USAGE_ROWS,
  DEFAULT_USAGE_RETENTION_DAYS
} from "../observability/sqlite-usage.js";
import { readStandaloneTextAsset } from "./assets.js";
import { fetchReleaseManifest } from "./manifest-fetch.js";
import type { ReleaseTrustKey } from "./release-signature.js";
import {
  installStandaloneRelease,
  readCurrentStandaloneActivation,
  resolveCurrentStandaloneExecutable,
  rollbackStandaloneRelease,
  verifyCurrentStandaloneIntegrity,
  type ActivationRecord
} from "./installer.js";
import {
  readInstallationMetadata,
  writeInstallationMetadata,
  type InstallationMetadata
} from "./installation-metadata.js";
import { ensureClientEnvFile, OFFICIAL_RELEASE_MANIFEST_URL } from "./product-setup.js";
import { userPlatformLayout } from "./platform-layout.js";
import { resolveRuntimeIdentity, runtimeCanExecuteBinary } from "./runtime-identity.js";
import {
  activateSystemService,
  configureSystemService,
  preflightSystemService
} from "./service-setup.js";
import { currentReleaseTarget } from "./release-manifest.js";
import {
  assertRuntimeEnvironmentCompatibleWithRelease,
  listRuntimeEnvironmentIncompatibilities,
  readClientEnvironmentFile,
  readRuntimeEnvironmentFile,
  serializeRuntimeEnvironment
} from "./runtime-env-file.js";

export type DiagnosticLevel = "PASS" | "WARN" | "FAIL" | "INFO";

export interface DiagnosticItem {
  readonly level: DiagnosticLevel;
  readonly code: string;
  readonly message: string;
  readonly action?: string;
}

export interface InstalledProductContext {
  readonly installation: InstallationMetadata;
  readonly statePaths: ManagedStatePaths;
}

export interface ProductStatus {
  readonly version: string;
  readonly buildCommit: string;
  readonly runningVersion?: string;
  readonly runningBuildCommit?: string;
  readonly versionMismatch: boolean;
  readonly installMode: InstallationMetadata["installMode"];
  readonly serviceMode: InstallationMetadata["serviceMode"];
  readonly installRoot: string;
  readonly stateRoot: string;
  readonly configRoot: string;
  readonly authorityMode: "restricted" | "autonomous";
  readonly paths: readonly string[];
  readonly commands: number;
  readonly mcpServers: number;
  readonly mcpServersEnabled: number;
  readonly installedIntegrity: "ok" | "failed";
  readonly gateway: "running" | "unreachable";
  readonly mcpEndpoint: string;
  readonly ownerConsoleUrl: string;
  readonly ownerPassphraseFile: string;
}

export interface ManagementDependencies {
  readonly fetch?: typeof fetch;
  readonly stateRoot?: string;
  readonly run?: (
    command: string,
    args: readonly string[]
  ) => Promise<{
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
  }>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly serviceUnitRoot?: string;
  readonly isRoot?: () => boolean;
  readonly releaseTrustKeys?: readonly ReleaseTrustKey[];
}

async function defaultRun(
  command: string,
  args: readonly string[]
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"], shell: false });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code) =>
      resolvePromise({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8")
      })
    );
  });
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export async function discoverInstalledProduct(
  dependencies: Pick<ManagementDependencies, "stateRoot"> = {}
): Promise<InstalledProductContext> {
  const candidates = unique([
    ...(dependencies.stateRoot === undefined ? [] : [dependencies.stateRoot]),
    managedStatePaths().root,
    ...(process.platform === "linux" ? ["/var/lib/slnctrz-mcp"] : [])
  ]);
  for (const root of candidates) {
    if (!isAbsolute(root)) continue;
    const paths = managedStatePaths(root);
    const installation = await readInstallationMetadata(paths.installationMetadataFile).catch(
      () => undefined
    );
    if (installation !== undefined) return { installation, statePaths: paths };
  }
  throw new Error(
    `installation_not_found: no SlncTrZ installation metadata found under ${candidates.join(", ")}`
  );
}

function appendCsvValue(raw: string | undefined, value: string): string | undefined {
  if (raw === undefined) return undefined;
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (!entries.some((entry) => entry.toLowerCase() === value.toLowerCase())) entries.push(value);
  return entries.join(",");
}

function gatewayEnvironmentText(environment: NodeJS.ProcessEnv): string {
  return serializeRuntimeEnvironment(environment);
}

async function atomicText(path: string, content: string, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.tmp-${randomUUID()}`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function productAsset(key: string): Promise<string> {
  const embedded = readStandaloneTextAsset(key);
  if (embedded !== undefined) return embedded;
  return readFile(join(resolveApplicationRoot(), key), "utf8");
}

interface RunningIdentity {
  readonly version: string;
  readonly buildCommit: string;
  readonly authorityMode?: "restricted" | "autonomous";
}

async function runningIdentity(
  context: InstalledProductContext,
  fetchImpl: typeof fetch,
  controlHost: "127.0.0.1" | "::1",
  controlPort: number
): Promise<RunningIdentity | undefined> {
  let passphrase: string;
  try {
    passphrase = (await readFile(context.statePaths.ownerPassphraseFile, "utf8")).replace(
      /\r?\n$/u,
      ""
    );
  } catch {
    return undefined;
  }
  if (passphrase.length === 0) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  timer.unref();
  try {
    const controlAddress = controlHost === "::1" ? `[${controlHost}]` : controlHost;
    const response = await fetchImpl(`http://${controlAddress}:${controlPort}/status`, {
      headers: { authorization: `Bearer ${passphrase}` },
      signal: controller.signal
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as unknown;
    if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
    const record = body as Record<string, unknown>;
    if (typeof record.version !== "string" || typeof record.buildCommit !== "string") {
      return undefined;
    }
    const authorityMode =
      record.authorityMode === "restricted" || record.authorityMode === "autonomous"
        ? record.authorityMode
        : undefined;
    return {
      version: record.version,
      buildCommit: record.buildCommit,
      ...(authorityMode === undefined ? {} : { authorityMode })
    };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function gatewayReachable(
  installation: InstallationMetadata,
  fetchImpl: typeof fetch
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  timer.unref();
  try {
    const response = await fetchImpl(`http://127.0.0.1:${installation.port}/healthz`, {
      signal: controller.signal
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function systemServiceDependencies(dependencies: ManagementDependencies) {
  return {
    ...(dependencies.run === undefined ? {} : { run: dependencies.run }),
    ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
    ...(dependencies.sleep === undefined ? {} : { sleep: dependencies.sleep }),
    ...(dependencies.serviceUnitRoot === undefined
      ? {}
      : { serviceUnitRoot: dependencies.serviceUnitRoot }),
    ...(dependencies.isRoot === undefined ? {} : { isRoot: dependencies.isRoot })
  };
}

function installedSystemServiceSetup(
  context: InstalledProductContext,
  options: {
    readonly activation?: ActivationRecord;
    readonly rollbackActivation?: ActivationRecord;
    readonly lifecycleIntentReason?: "release_restart";
  } = {}
) {
  return {
    installation: context.installation,
    gatewayConfigFile: join(context.installation.configRoot, "gateway.env"),
    runtimeIdentity: resolveRuntimeIdentity({ installMode: "system" }),
    ownerPassphraseFile: context.statePaths.ownerPassphraseFile,
    ...options
  };
}

async function preflightInstalledSystemService(
  context: InstalledProductContext,
  dependencies: ManagementDependencies
): Promise<void> {
  if (context.installation.installMode !== "system") return;
  await preflightSystemService(
    installedSystemServiceSetup(context),
    systemServiceDependencies(dependencies)
  );
}

async function configureInstalledSystemService(
  context: InstalledProductContext,
  dependencies: ManagementDependencies
): Promise<boolean> {
  if (context.installation.installMode !== "system") return false;
  const configured = await configureSystemService(
    installedSystemServiceSetup(context),
    systemServiceDependencies(dependencies)
  );
  return configured.changed;
}

async function activateInstalledSystemService(
  context: InstalledProductContext,
  activation: ActivationRecord,
  rollbackActivation: ActivationRecord | undefined,
  dependencies: ManagementDependencies
): Promise<void> {
  if (context.installation.installMode !== "system") return;
  await activateSystemService(
    installedSystemServiceSetup(context, {
      activation,
      lifecycleIntentReason: "release_restart",
      ...(rollbackActivation === undefined ? {} : { rollbackActivation })
    }),
    systemServiceDependencies(dependencies)
  );
}

async function loadPolicyState(context: InstalledProductContext) {
  return loadPolicyDocument(context.statePaths.policyFile);
}

async function countCommands(context: InstalledProductContext): Promise<number> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(context.statePaths.commandCatalogFile, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `command_catalog_invalid: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const entries = parseCommandAllowlist(raw);
  compileCommandCatalog(entries);
  return entries.length;
}

async function providerCounts(
  context: InstalledProductContext
): Promise<{ readonly total: number; readonly enabled: number }> {
  const providers = await createMcpProviderStore(context.statePaths.mcpProvidersFile).list();
  return {
    total: providers.length,
    enabled: providers.filter((provider) => provider.enabled).length
  };
}

export async function readProductStatus(
  dependencies: ManagementDependencies = {}
): Promise<ProductStatus> {
  const context = await discoverInstalledProduct(dependencies);
  const policy = await loadPolicyState(context);
  const fetchImpl = dependencies.fetch ?? fetch;
  const environment = await readRuntimeEnvironmentFile(
    join(context.installation.configRoot, "gateway.env")
  );
  const runtime = readRuntimeConfig(environment);
  const [commands, providers, integrityRecord, running, identity] = await Promise.all([
    countCommands(context),
    providerCounts(context),
    verifyCurrentStandaloneIntegrity(context.installation.installRoot).catch(() => undefined),
    gatewayReachable(context.installation, fetchImpl),
    runningIdentity(context, fetchImpl, runtime.controlHost, runtime.controlPort)
  ]);
  const installedVersion = integrityRecord?.activation.version ?? "unknown";
  const versionMismatch =
    identity !== undefined &&
    installedVersion !== "unknown" &&
    identity.version !== installedVersion;
  return {
    version: installedVersion,
    buildCommit: identity?.buildCommit ?? process.env.SLNCTRZ_BUILD_COMMIT ?? "unknown",
    ...(identity === undefined
      ? {}
      : { runningVersion: identity.version, runningBuildCommit: identity.buildCommit }),
    versionMismatch,
    installMode: context.installation.installMode,
    serviceMode: context.installation.serviceMode,
    installRoot: context.installation.installRoot,
    stateRoot: context.installation.stateRoot,
    configRoot: context.installation.configRoot,
    authorityMode: policy.authorityMode ?? "restricted",
    paths: [...policy.paths],
    commands,
    mcpServers: providers.total,
    mcpServersEnabled: providers.enabled,
    installedIntegrity: integrityRecord === undefined ? "failed" : "ok",
    gateway: running ? "running" : "unreachable",
    mcpEndpoint: runtime.publicMcpUrl.href,
    ownerConsoleUrl: `${runtime.publicMcpUrl.origin}/`,
    ownerPassphraseFile: context.statePaths.ownerPassphraseFile
  };
}

function diagnostic(
  level: DiagnosticLevel,
  code: string,
  message: string,
  action?: string
): DiagnosticItem {
  return {
    level,
    code,
    message,
    ...(action === undefined ? {} : { action })
  };
}

export async function runDoctor(
  dependencies: ManagementDependencies = {}
): Promise<readonly DiagnosticItem[]> {
  const items: DiagnosticItem[] = [];
  let context: InstalledProductContext;
  try {
    context = await discoverInstalledProduct(dependencies);
    items.push(
      diagnostic("PASS", "installation_metadata_valid", "Installation metadata is valid.")
    );
  } catch (error) {
    return [
      diagnostic(
        "FAIL",
        "installation_metadata_missing",
        error instanceof Error ? error.message : "Installation metadata is unavailable.",
        "Run slnctrz-mcp setup or restore installation.json."
      )
    ];
  }

  let installedActivation: ActivationRecord | undefined;
  let installedExecutable: string | undefined;
  try {
    const integrity = await verifyCurrentStandaloneIntegrity(context.installation.installRoot);
    installedActivation = integrity.activation;
    installedExecutable = integrity.executable;
    items.push(
      diagnostic(
        "PASS",
        "installed_release_integrity_ok",
        `Installed release ${integrity.activation.version} matches size and SHA-256 metadata.`
      )
    );
    const marker = await readInstallMarker(context.installation.installRoot);
    if (
      marker.installationId !== context.installation.installationId ||
      resolve(marker.stateRoot) !== resolve(context.installation.stateRoot)
    ) {
      throw new Error("installation identity marker does not match managed state");
    }
    items.push(
      diagnostic(
        "PASS",
        "installation_identity_match",
        "Install-root and state identity markers match."
      )
    );
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "installed_release_integrity_failed",
        error instanceof Error ? error.message : "Installed release integrity failed.",
        "Run slnctrz-mcp repair or rollback to a verified release."
      )
    );
  }

  try {
    const policy = await loadPolicyState(context);
    items.push(
      diagnostic(
        "PASS",
        "policy_valid",
        `Policy is valid: ${policy.paths.length} Path(s), authority ${policy.authorityMode ?? "restricted"}.`
      )
    );
    for (const path of policy.paths) {
      try {
        const canonical = await realpath(path);
        await access(canonical, constants.R_OK);
        items.push(diagnostic("PASS", "path_readable", `Path readable: ${canonical}`));
      } catch {
        items.push(
          diagnostic(
            "FAIL",
            "path_os_permission_denied",
            `Configured Path is missing or unreadable: ${path}`,
            "Fix OS permissions or remove the Path in Owner Console."
          )
        );
      }
    }
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "policy_invalid",
        error instanceof Error ? error.message : "Policy is invalid.",
        "Restore a valid policy backup; doctor will not overwrite it."
      )
    );
  }

  try {
    const commands = await countCommands(context);
    items.push(
      diagnostic("PASS", "command_catalog_valid", `Command catalog valid: ${commands} rule(s).`)
    );
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "command_catalog_invalid",
        error instanceof Error ? error.message : "Command catalog is invalid.",
        "Use repair only if the catalog is missing; invalid existing content is preserved."
      )
    );
  }

  for (const [code, label, path] of [
    ["state_root_permissions", "State root", context.statePaths.root],
    ["mcp_state_permissions", "MCP state directory", context.statePaths.mcpDirectory],
    [
      "mcp_credentials_permissions",
      "MCP credentials directory",
      context.statePaths.mcpCredentialsDirectory
    ],
    ["secrets_directory_permissions", "Secrets directory", context.statePaths.secretsDirectory]
  ] as const) {
    try {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) {
        throw new Error(`${label} is not a plain directory`);
      }
      if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
        items.push(
          diagnostic(
            "FAIL",
            `${code}_unsafe`,
            `${label} is accessible to group/other users: ${path}`,
            "Run slnctrz-mcp repair to reassert the managed-state private directory modes."
          )
        );
      } else {
        items.push(diagnostic("PASS", `${code}_ok`, `${label} is private: ${path}`));
      }
    } catch (error) {
      items.push(
        diagnostic(
          "FAIL",
          `${code}_invalid`,
          error instanceof Error ? error.message : `${label} could not be inspected.`,
          "Restore the managed-state layout before starting the gateway."
        )
      );
    }
  }

  try {
    const info = await lstat(context.statePaths.ownerPassphraseFile);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("owner passphrase path is unsafe");
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      items.push(
        diagnostic(
          "FAIL",
          "owner_secret_permissions_unsafe",
          "Owner Passphrase is readable by group/other users.",
          "Run slnctrz-mcp repair to restore private mode."
        )
      );
    } else {
      items.push(
        diagnostic(
          "PASS",
          "owner_secret_present",
          `Owner Passphrase recovery file is present at ${context.statePaths.ownerPassphraseFile}.`
        )
      );
    }
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "owner_secret_missing",
        error instanceof Error ? error.message : "Owner Passphrase recovery file is unavailable.",
        "Restore the recovery file from backup; do not silently regenerate an existing installation credential."
      )
    );
  }

  try {
    const providers = await providerCounts(context);
    items.push(
      diagnostic(
        "PASS",
        "provider_store_valid",
        `MCP provider store valid: ${providers.enabled}/${providers.total} enabled.`
      )
    );
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "provider_store_invalid",
        error instanceof Error ? error.message : "MCP provider store is invalid.",
        "Inspect providers.json; doctor will not delete provider configuration."
      )
    );
  }

  try {
    const info = await lstat(context.statePaths.auditDatabaseFile);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Audit database path is unsafe");
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      items.push(
        diagnostic(
          "FAIL",
          "audit_store_permissions_unsafe",
          "Audit database is accessible to group/other users.",
          "Restrict the audit database to the gateway account before continuing."
        )
      );
    } else {
      items.push(
        diagnostic(
          "PASS",
          "audit_store_present",
          `Audit database is present (${Math.ceil(info.size / 1024)} KiB); persisted retention is bounded to ${DEFAULT_MAX_PERSISTED_AUDIT_ROWS.toLocaleString("en-US")} rows by default.`
        )
      );
    }
  } catch {
    items.push(
      diagnostic(
        "WARN",
        "audit_store_missing",
        "Audit database is not present yet.",
        "Start the gateway once; investigate if audit initialization continues to fail."
      )
    );
  }

  try {
    const info = await lstat(context.statePaths.usageDatabaseFile);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Usage database path is unsafe");
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      items.push(
        diagnostic(
          "FAIL",
          "usage_store_permissions_unsafe",
          "Usage database is accessible to group/other users.",
          "Restrict the usage database to the gateway account before continuing."
        )
      );
    } else {
      items.push(
        diagnostic(
          "PASS",
          "usage_store_present",
          `Usage database is present (${Math.ceil(info.size / 1024)} KiB); telemetry retains up to ${DEFAULT_USAGE_RETENTION_DAYS} days and ${DEFAULT_MAX_PERSISTED_USAGE_ROWS.toLocaleString("en-US")} rows per bounded usage table by default.`
        )
      );
    }
  } catch {
    items.push(
      diagnostic(
        "WARN",
        "usage_store_missing",
        "Usage database is not present yet.",
        "Start the v0.3.1 gateway once; normal MCP work remains available if usage telemetry cannot initialize."
      )
    );
  }

  try {
    const fs = await statfs(context.installation.installRoot);
    const freeBytes = Number(fs.bavail) * Number(fs.bsize);
    items.push(
      diagnostic(
        freeBytes < 256 * 1024 * 1024 ? "WARN" : "PASS",
        freeBytes < 256 * 1024 * 1024 ? "disk_space_low" : "disk_space_ok",
        `Free space near install root: ${Math.floor(freeBytes / (1024 * 1024))} MiB.`,
        freeBytes < 256 * 1024 * 1024 ? "Free disk space before updating." : undefined
      )
    );
  } catch {
    items.push(diagnostic("INFO", "disk_space_unknown", "Disk free-space check is unavailable."));
  }

  let gatewayEnvironment: NodeJS.ProcessEnv | undefined;
  try {
    const environment = await readRuntimeEnvironmentFile(
      join(context.installation.configRoot, "gateway.env")
    );
    gatewayEnvironment = environment;
    const runtime = readRuntimeConfig(environment);
    items.push(
      diagnostic(
        "PASS",
        "runtime_config_valid",
        `Runtime config valid: ${runtime.host}:${runtime.port} -> ${runtime.publicMcpUrl.href}`
      )
    );
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "runtime_config_invalid",
        error instanceof Error ? error.message : "Runtime configuration is invalid.",
        "Use slnctrz-mcp config show and a validated config set command."
      )
    );
  }

  const platformLayout = userPlatformLayout();
  const launcherPath = join(context.installation.installRoot, platformLayout.launcherFileName);
  try {
    let launcherInfo;
    try {
      launcherInfo = await lstat(launcherPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (launcherInfo === undefined) {
      items.push(
        diagnostic(
          "FAIL",
          "launcher_missing",
          `Managed launcher is missing: ${launcherPath}`,
          "Run slnctrz-mcp repair to restore the managed launcher, then restart the gateway and rerun doctor."
        )
      );
    } else if (!launcherInfo.isFile() || launcherInfo.isSymbolicLink()) {
      items.push(
        diagnostic(
          "FAIL",
          "launcher_unsafe",
          `Managed launcher is not a regular file: ${launcherPath}`,
          "Run slnctrz-mcp repair to restore the managed launcher, then restart the gateway and rerun doctor."
        )
      );
    } else if (platformLayout.launcherKind === "posix-script") {
      let launcherHealthy = true;
      const launcherText = await readFile(launcherPath, "utf8");
      const expectedLauncher = await productAsset("config/systemd/slnctrz-mcp-launcher.sh");
      if (launcherText !== expectedLauncher) {
        launcherHealthy = false;
        items.push(
          diagnostic(
            "FAIL",
            "launcher_managed_mismatch",
            `Managed launcher ${launcherPath} differs from the launcher shipped with the active release; it may reject current runtime keys.`,
            "Run slnctrz-mcp repair to refresh the managed launcher, then restart the gateway and rerun doctor."
          )
        );
      }
      if ((launcherInfo.mode & 0o777) !== 0o755) {
        launcherHealthy = false;
        items.push(
          diagnostic(
            "FAIL",
            "launcher_mode_mismatch",
            `Managed launcher mode is ${(launcherInfo.mode & 0o777).toString(8).padStart(3, "0")}; expected 755.`,
            "Run slnctrz-mcp repair to restore the managed launcher mode, then rerun doctor."
          )
        );
      }
      if (gatewayEnvironment !== undefined) {
        const supportedKeys = new Set(
          [...launcherText.matchAll(/^\s*(SLNCTRZ_[A-Z0-9_]+)=\*\)/gmu)].map((match) => match[1])
        );
        const unsupportedKeys = Object.keys(gatewayEnvironment).filter(
          (key) => gatewayEnvironment?.[key] !== undefined && !supportedKeys.has(key)
        );
        if (unsupportedKeys.length > 0) {
          launcherHealthy = false;
          items.push(
            diagnostic(
              "FAIL",
              "launcher_config_key_mismatch",
              `Managed launcher does not accept configured runtime key(s): ${unsupportedKeys.join(", ")}.`,
              `Run slnctrz-mcp repair to refresh the managed launcher, or remove those keys from ${join(context.installation.configRoot, "gateway.env")}, then restart the gateway.`
            )
          );
        }
      }
      if (launcherHealthy) {
        items.push(
          diagnostic(
            "PASS",
            "launcher_managed_ok",
            "Managed launcher matches the active release and accepts the configured runtime keys."
          )
        );
      }
    } else {
      let launcherHealthy = true;
      let activeExecutable = installedExecutable;
      if (activeExecutable === undefined) {
        activeExecutable = await resolveCurrentStandaloneExecutable(
          context.installation.installRoot
        ).catch(() => undefined);
      }
      if (activeExecutable !== undefined) {
        const [launcherBytes, activeBytes] = await Promise.all([
          readFile(launcherPath),
          readFile(activeExecutable)
        ]);
        if (!launcherBytes.equals(activeBytes)) {
          launcherHealthy = false;
          items.push(
            diagnostic(
              "FAIL",
              "launcher_managed_mismatch",
              "Managed launcher differs from the active installed executable.",
              "Run slnctrz-mcp repair to refresh the managed launcher, then restart the gateway and rerun doctor."
            )
          );
        }
      }
      if (launcherHealthy) {
        items.push(
          diagnostic(
            "PASS",
            "launcher_managed_ok",
            "Managed launcher matches the active installed executable."
          )
        );
      }
    }
  } catch (error) {
    items.push(
      diagnostic(
        "FAIL",
        "launcher_inspection_failed",
        error instanceof Error ? error.message : "Managed launcher could not be inspected.",
        "Run slnctrz-mcp repair to restore the managed launcher, then rerun doctor."
      )
    );
  }

  if (installedActivation !== undefined && gatewayEnvironment !== undefined) {
    const activeVersion = installedActivation.version;
    const configFile = join(context.installation.configRoot, "gateway.env");
    const activeIncompatibilities = listRuntimeEnvironmentIncompatibilities(
      gatewayEnvironment,
      activeVersion
    );
    if (activeIncompatibilities.length > 0) {
      const keys = activeIncompatibilities.map((issue) => issue.key).join(", ");
      items.push(
        diagnostic(
          "FAIL",
          "runtime_config_release_incompatible",
          `Configured runtime key(s) are not supported by active release ${activeVersion}: ${activeIncompatibilities.map((issue) => `${issue.key} (requires ${issue.minimumVersion}+)`).join(", ")}.`,
          `Remove ${keys} from ${configFile} or update to a release that supports them, then rerun slnctrz-mcp doctor.`
        )
      );
    } else {
      items.push(
        diagnostic(
          "PASS",
          "runtime_config_release_compatible",
          `Configured runtime settings are compatible with active release ${activeVersion}.`
        )
      );
    }
    const previousVersion = installedActivation.previousVersion;
    if (previousVersion === undefined) {
      items.push(
        diagnostic(
          "INFO",
          "rollback_target_unavailable",
          "No previous release is recorded; rollback compatibility was not checked."
        )
      );
    } else {
      const rollbackIncompatibilities = listRuntimeEnvironmentIncompatibilities(
        gatewayEnvironment,
        previousVersion
      );
      if (rollbackIncompatibilities.length > 0) {
        const keys = rollbackIncompatibilities.map((issue) => issue.key).join(", ");
        items.push(
          diagnostic(
            "WARN",
            "rollback_config_incompatible",
            `Rollback to ${previousVersion} is blocked by configured runtime key(s): ${rollbackIncompatibilities.map((issue) => `${issue.key} (requires ${issue.minimumVersion}+)`).join(", ")}.`,
            `Before rolling back to ${previousVersion}, remove ${keys} from ${configFile} or remain on ${activeVersion}; rerun slnctrz-mcp doctor after rollback.`
          )
        );
      } else {
        items.push(
          diagnostic(
            "PASS",
            "rollback_config_compatible",
            `Configured runtime settings are compatible with rollback target ${previousVersion}.`
          )
        );
      }
    }
  }

  const fetchImpl = dependencies.fetch ?? fetch;
  const running = await gatewayReachable(context.installation, fetchImpl);
  items.push(
    diagnostic(
      running ? "PASS" : context.installation.serviceMode === "systemd" ? "FAIL" : "WARN",
      running ? "gateway_reachable" : "gateway_unreachable",
      running
        ? "Gateway health endpoint is reachable."
        : "Gateway health endpoint is not reachable.",
      running ? undefined : "Start/restart the gateway, then rerun doctor."
    )
  );

  if (running) {
    let identityRuntime: ReturnType<typeof readRuntimeConfig> | undefined;
    try {
      identityRuntime = readRuntimeConfig(
        await readRuntimeEnvironmentFile(join(context.installation.configRoot, "gateway.env"))
      );
    } catch {
      identityRuntime = undefined;
    }
    const identity =
      identityRuntime === undefined
        ? undefined
        : await runningIdentity(
            context,
            fetchImpl,
            identityRuntime.controlHost,
            identityRuntime.controlPort
          );
    if (identity === undefined) {
      items.push(
        diagnostic(
          "WARN",
          "running_identity_unavailable",
          "Gateway is healthy but authenticated running-version identity could not be read.",
          "If the Owner Passphrase was rotated, restart the gateway; otherwise inspect the loopback control plane."
        )
      );
    } else {
      const installed = await verifyCurrentStandaloneIntegrity(
        context.installation.installRoot
      ).catch(() => undefined);
      if (installed !== undefined && installed.activation.version !== identity.version) {
        items.push(
          diagnostic(
            "FAIL",
            "running_version_mismatch",
            `Installed version ${installed.activation.version} differs from running version ${identity.version}.`,
            "Restart the gateway and verify health before continuing update/rollback operations."
          )
        );
      } else {
        items.push(
          diagnostic(
            "PASS",
            "running_version_match",
            `Running version ${identity.version} matches the active installed release.`
          )
        );
      }
    }
  }

  return Object.freeze(items);
}

export async function showProductConfig(
  dependencies: ManagementDependencies = {}
): Promise<Record<string, unknown>> {
  const context = await discoverInstalledProduct(dependencies);
  const environment = await readRuntimeEnvironmentFile(
    join(context.installation.configRoot, "gateway.env")
  );
  const runtime = readRuntimeConfig(environment);
  const policy = await loadPolicyState(context);
  const clientFile = join(context.installation.configRoot, "client.env");
  let staticClientId: string | undefined;
  try {
    staticClientId = (await readClientEnvironmentFile(clientFile)).SLNCTRZ_CLIENT_ID;
  } catch {
    // client.env is optional; a pre-provisioning install has no static client.
  }
  return {
    installMode: context.installation.installMode,
    serviceMode: context.installation.serviceMode,
    installRoot: context.installation.installRoot,
    stateRoot: context.installation.stateRoot,
    configRoot: context.installation.configRoot,
    releaseChannel: context.installation.releaseChannel,
    host: runtime.host,
    port: runtime.port,
    accessMode: environment.SLNCTRZ_PUBLIC_URL === undefined ? "local" : "public",
    publicMcpUrl: runtime.publicMcpUrl.href,
    ownerConsoleEnabled: runtime.ownerWebEnabled,
    harnessRoot: runtime.harnessRoot ?? join(context.installation.stateRoot, "harness"),
    globalInstructions: join(
      runtime.harnessRoot ?? join(context.installation.stateRoot, "harness"),
      "AGENTS.md"
    ),
    skillsDirectory: join(
      runtime.harnessRoot ?? join(context.installation.stateRoot, "harness"),
      "skills"
    ),
    authorityMode: policy.authorityMode ?? "restricted",
    paths: [...policy.paths],
    ...(staticClientId === undefined ? {} : { staticClientId, staticClientFile: clientFile })
  };
}

function metadataInput(
  installation: InstallationMetadata,
  overrides: {
    readonly host?: string;
    readonly port?: number;
    readonly publicMcpUrl?: string | null;
  } = {}
) {
  const publicMcpUrl = Object.prototype.hasOwnProperty.call(overrides, "publicMcpUrl")
    ? overrides.publicMcpUrl
    : installation.publicMcpUrl;
  return {
    installMode: installation.installMode,
    installRoot: installation.installRoot,
    stateRoot: installation.stateRoot,
    configRoot: installation.configRoot,
    serviceMode: installation.serviceMode,
    serviceName: installation.serviceName,
    releaseChannel: installation.releaseChannel,
    host: overrides.host ?? installation.host,
    port: overrides.port ?? installation.port,
    ...(publicMcpUrl === undefined || publicMcpUrl === null ? {} : { publicMcpUrl }),
    authorityMode: installation.authorityMode,
    initialPath: installation.initialPath
  };
}

export async function setProductConfig(
  key: "port" | "public-url" | "owner-console" | "host",
  value: string,
  dependencies: ManagementDependencies = {}
): Promise<{ readonly restartRequired: true; readonly config: Record<string, unknown> }> {
  const context = await discoverInstalledProduct(dependencies);
  const configFile = join(context.installation.configRoot, "gateway.env");
  const environment = await readRuntimeEnvironmentFile(configFile);
  let metadataOverrides: { host?: string; port?: number; publicMcpUrl?: string | null } = {};

  if (key === "port") {
    const port = Number(value);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
      throw new Error("port_invalid: port must be an integer from 1 to 65535");
    }
    environment.SLNCTRZ_PORT = String(port);
    metadataOverrides = { port };
  } else if (key === "host") {
    if (/[\r\n]/u.test(value) || value.length === 0) throw new Error("host_invalid");
    environment.SLNCTRZ_HOST = value;
    metadataOverrides = { host: value };
  } else if (key === "public-url") {
    if (value === "local") {
      delete environment.SLNCTRZ_PUBLIC_URL;
      metadataOverrides = { publicMcpUrl: null };
    } else {
      let publicUrl: URL;
      try {
        publicUrl = new URL(value);
      } catch {
        throw new Error("public_url_invalid: public-url must be a valid URL");
      }
      environment.SLNCTRZ_PUBLIC_URL = value;
      environment.SLNCTRZ_ALLOWED_HOSTS = appendCsvValue(
        environment.SLNCTRZ_ALLOWED_HOSTS,
        publicUrl.hostname
      );
      if (environment.SLNCTRZ_OWNER_WEB_ENABLED === "true") {
        environment.SLNCTRZ_ALLOWED_ORIGINS = appendCsvValue(
          environment.SLNCTRZ_ALLOWED_ORIGINS,
          publicUrl.hostname
        );
      }
      metadataOverrides = { publicMcpUrl: value };
    }
  } else {
    if (value !== "true" && value !== "false") {
      throw new Error("owner_console_invalid: expected true or false");
    }
    environment.SLNCTRZ_OWNER_WEB_ENABLED = value;
  }

  environment.SLNCTRZ_STATE_ROOT = context.installation.stateRoot;
  const validated = readRuntimeConfig(environment);
  await atomicText(configFile, gatewayEnvironmentText(environment), 0o600);
  await writeInstallationMetadata(
    context.statePaths.installationMetadataFile,
    metadataInput(context.installation, {
      ...metadataOverrides,
      host: validated.host,
      port: validated.port,
      ...(environment.SLNCTRZ_PUBLIC_URL === undefined
        ? { publicMcpUrl: null }
        : { publicMcpUrl: validated.publicMcpUrl.href })
    }),
    context.installation
  );
  return { restartRequired: true, config: await showProductConfig(dependencies) };
}

export async function updateProduct(
  options: { readonly manifestUrl?: string } = {},
  dependencies: ManagementDependencies = {}
): Promise<{ readonly activation: ActivationRecord; readonly restartRequired: boolean }> {
  const context = await discoverInstalledProduct(dependencies);
  const manifest = await fetchReleaseManifest(
    options.manifestUrl ?? OFFICIAL_RELEASE_MANIFEST_URL,
    {
      ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
      ...(dependencies.releaseTrustKeys === undefined
        ? {}
        : { trustedKeys: dependencies.releaseTrustKeys })
    }
  );
  const rollbackActivation = await readCurrentStandaloneActivation(
    context.installation.installRoot
  );
  if (context.installation.installMode === "system") {
    // This preflight is deliberately non-mutating: a failed artifact download must not change
    // service identity, unit content, or state ownership under the still-running old process.
    await preflightInstalledSystemService(context, dependencies);
  }
  // Prepare client config before publishing a new activation. Config I/O failure must leave
  // the selected release and the running service untouched.
  await ensureClientEnvFile(context.installation.configRoot, {});
  const activation = await installStandaloneRelease({
    installRoot: context.installation.installRoot,
    manifest,
    target: currentReleaseTarget(),
    ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch })
  });
  if (context.installation.installMode === "system") {
    await activateInstalledSystemService(context, activation, rollbackActivation, dependencies);
    return { activation, restartRequired: false };
  }
  return { activation, restartRequired: true };
}

export async function rollbackProduct(
  dependencies: ManagementDependencies = {}
): Promise<{ readonly activation: ActivationRecord; readonly restartRequired: boolean }> {
  const context = await discoverInstalledProduct(dependencies);
  const rollbackActivation = await readCurrentStandaloneActivation(
    context.installation.installRoot
  );
  if (rollbackActivation?.previousVersion !== undefined) {
    const environment = await readRuntimeEnvironmentFile(
      join(context.installation.configRoot, "gateway.env")
    );
    assertRuntimeEnvironmentCompatibleWithRelease(environment, rollbackActivation.previousVersion);
  }
  if (context.installation.installMode === "system") {
    await preflightInstalledSystemService(context, dependencies);
  }
  const activation = await rollbackStandaloneRelease({
    installRoot: context.installation.installRoot
  });
  if (context.installation.installMode === "system") {
    await activateInstalledSystemService(context, activation, rollbackActivation, dependencies);
    return { activation, restartRequired: false };
  }
  return { activation, restartRequired: true };
}

export async function repairProduct(
  dependencies: ManagementDependencies = {}
): Promise<{ readonly changes: readonly string[]; readonly restartRequired: boolean }> {
  const context = await discoverInstalledProduct(dependencies);
  const changes: string[] = [];
  const harnessConfig = await readRuntimeEnvironmentFile(
    join(context.installation.configRoot, "gateway.env")
  );
  await ensureHarnessLayout(
    readRuntimeConfig(harnessConfig).harnessRoot ?? join(context.installation.stateRoot, "harness")
  );

  if (process.platform !== "win32") {
    const managedDirectories = [
      context.statePaths.root,
      context.statePaths.mcpDirectory,
      context.statePaths.mcpCredentialsDirectory,
      context.statePaths.secretsDirectory
    ];
    const beforeModes = await Promise.all(
      managedDirectories.map(async (path) => (await lstat(path)).mode & 0o777)
    );
    await ensureManagedStateLayout(context.statePaths);
    if (beforeModes.some((mode) => mode !== 0o700)) changes.push("fixed_managed_state_modes");
  } else {
    await ensureManagedStateLayout(context.statePaths);
  }

  const markerFile = join(context.installation.installRoot, "installation-marker.json");
  try {
    await access(markerFile, constants.F_OK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await verifyCurrentStandaloneIntegrity(context.installation.installRoot);
    await atomicText(
      markerFile,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          installationId: context.installation.installationId,
          stateRoot: context.installation.stateRoot
        },
        null,
        2
      )}\n`,
      0o644
    );
    changes.push("restored_installation_marker");
  }

  const platformLayout = userPlatformLayout();
  const launcher = join(context.installation.installRoot, platformLayout.launcherFileName);
  if (platformLayout.launcherKind === "native-copy") {
    let launcherExists = false;
    try {
      const info = await lstat(launcher);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("launcher_invalid");
      launcherExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let activeExecutable: string | undefined;
    try {
      activeExecutable = await resolveCurrentStandaloneExecutable(context.installation.installRoot);
    } catch (error) {
      if (!launcherExists) throw error;
    }
    let launcherMatches = false;
    if (launcherExists && activeExecutable !== undefined) {
      const [launcherBytes, activeBytes] = await Promise.all([
        readFile(launcher),
        readFile(activeExecutable)
      ]);
      launcherMatches = launcherBytes.equals(activeBytes);
    }
    if (activeExecutable !== undefined && !launcherMatches) {
      await copyFile(activeExecutable, launcher);
      changes.push("restored_launcher");
    }
  } else {
    const expectedLauncher = await productAsset("config/systemd/slnctrz-mcp-launcher.sh");
    let existingLauncher: string | undefined;
    try {
      existingLauncher = await readFile(launcher, "utf8");
    } catch {
      existingLauncher = undefined;
    }
    if (existingLauncher !== expectedLauncher) {
      await atomicText(launcher, expectedLauncher, 0o755);
      changes.push("restored_launcher");
    } else {
      const info = await stat(launcher);
      if ((info.mode & 0o777) !== 0o755) {
        await chmod(launcher, 0o755);
        changes.push("fixed_launcher_mode");
      }
    }
  }

  const staging = join(context.installation.installRoot, ".staging");
  await mkdir(staging, { recursive: true, mode: 0o700 });
  const stagingEntries = await import("node:fs/promises").then(({ readdir }) => readdir(staging));
  if (stagingEntries.length > 0) {
    await Promise.all(
      stagingEntries.map((entry) => rm(join(staging, entry), { recursive: true, force: true }))
    );
    changes.push("cleaned_staging");
  }

  try {
    await access(context.statePaths.commandCatalogFile, constants.F_OK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const runtimeIdentity = resolveRuntimeIdentity({
      installMode: context.installation.installMode
    });
    const commandCatalog = await provisionDefaultCommandCatalog({
      paths: context.statePaths,
      appRoot: resolveApplicationRoot(),
      pathValue: runtimeIdentity.runtimePath,
      ...(context.installation.installMode === "system"
        ? {
            verifyResolvedBinary: (binary: string) =>
              runtimeCanExecuteBinary(runtimeIdentity, binary)
          }
        : {})
    });
    if (commandCatalog.status === "created") changes.push("restored_default_command_catalog");
  }

  try {
    const info = await lstat(context.statePaths.ownerPassphraseFile);
    if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
      await chmod(context.statePaths.ownerPassphraseFile, 0o600);
      changes.push("fixed_owner_secret_mode");
    }
  } catch {
    // Never regenerate a missing credential during repair.
  }

  const systemServiceChanged = await configureInstalledSystemService(context, dependencies);
  if (systemServiceChanged) changes.push("reconfigured_system_service_runtime_identity");

  return {
    changes: Object.freeze(changes),
    restartRequired: changes.includes("restored_launcher") || systemServiceChanged
  };
}

export async function rotateOwnerPassphrase(dependencies: ManagementDependencies = {}): Promise<{
  readonly passphrase: string;
  readonly recoveryFile: string;
  readonly restartRequired: true;
}> {
  const context = await discoverInstalledProduct(dependencies);
  const passphrase = randomBytes(24).toString("base64url");
  await atomicText(context.statePaths.ownerPassphraseFile, `${passphrase}\n`, 0o600);
  return {
    passphrase,
    recoveryFile: context.statePaths.ownerPassphraseFile,
    restartRequired: true
  };
}

interface InstallMarker {
  readonly schemaVersion: 1;
  readonly installationId: string;
  readonly stateRoot: string;
}

async function readInstallMarker(installRoot: string): Promise<InstallMarker> {
  const path = join(installRoot, "installation-marker.json");
  await assertPlainMarker(path, "installation_marker_invalid");
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    throw new Error("installation_marker_invalid");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("installation_marker_invalid");
  }
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    typeof record.installationId !== "string" ||
    typeof record.stateRoot !== "string" ||
    !isAbsolute(record.stateRoot) ||
    Object.keys(record).some(
      (key) => !["schemaVersion", "installationId", "stateRoot"].includes(key)
    )
  ) {
    throw new Error("installation_marker_invalid");
  }
  return {
    schemaVersion: 1,
    installationId: record.installationId,
    stateRoot: record.stateRoot
  };
}

async function safeManagedRoot(path: string): Promise<string> {
  const normalized = resolve(path);
  if (normalized === dirname(normalized)) throw new Error("managed_root_invalid");
  const info = await lstat(normalized);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("managed_root_invalid");
  return normalized;
}

async function assertPlainMarker(path: string, code: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(code);
}

function containsPath(root: string, child: string): boolean {
  const rel = relative(resolve(root), resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function powershellLiteral(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

/** Plan deletions before mutation, keeping retained legacy subtrees in place. */
async function collectRemovalTargets(root: string, retained: readonly string[]): Promise<string[]> {
  if (retained.includes(root)) return [];
  if (!retained.some((path) => containsPath(root, path))) return [root];
  const targets: string[] = [];
  for (const entry of await readdir(root)) {
    targets.push(...(await collectRemovalTargets(join(root, entry), retained)));
  }
  return targets;
}

async function existingRemovalTargets(
  roots: readonly string[],
  retained: readonly string[]
): Promise<string[]> {
  const targets: string[] = [];
  for (const root of roots) {
    try {
      await lstat(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    targets.push(...(await collectRemovalTargets(root, retained)));
  }
  return unique(targets).filter(
    (path, _index, all) => !all.some((parent) => parent !== path && containsPath(parent, path))
  );
}

async function scheduleWindowsInstallRootRemoval(targets: readonly string[]): Promise<void> {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  if (!systemRoot || !isAbsolute(systemRoot) || /["\r\n]/u.test(systemRoot))
    throw new Error("windows_uninstall_helper_failed");
  const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const handshakeRoot = await mkdtemp(join(tmpdir(), "slnctrz-uninstall-"));
  const readyFile = join(handshakeRoot, "ready");
  const goFile = join(handshakeRoot, "go");
  // Keep this worker free of cmdlets: cold PowerShell module loading can stall after READY.
  // Pin the live parent handle before acknowledgement; bound every subsequent wait.
  const script = [
    `$parentPid=${process.pid}`,
    "$parent = $null",
    "function RemoveManaged([string]$path) {",
    "  $attributes = [IO.File]::GetAttributes($path)",
    "  if (($attributes -band [IO.FileAttributes]::Directory) -ne 0) {",
    "    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) { foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($path)) { RemoveManaged $entry } }",
    "    [IO.File]::SetAttributes($path, $attributes -band (-bnot [IO.FileAttributes]::ReadOnly))",
    "    [IO.Directory]::Delete($path, $false)",
    "  } else { [IO.File]::SetAttributes($path, $attributes -band (-bnot [IO.FileAttributes]::ReadOnly)); [IO.File]::Delete($path) }",
    "}",
    "try {",
    "  $parent = [Diagnostics.Process]::GetProcessById($parentPid)",
    "  $null = $parent.Handle",
    `  [IO.File]::WriteAllText(${powershellLiteral(readyFile)}, 'ready')`,
    "  $deadline = [DateTime]::UtcNow.AddSeconds(20)",
    `  while (-not [IO.File]::Exists(${powershellLiteral(goFile)})) {`,
    "    if ([DateTime]::UtcNow -ge $deadline) { exit 1 }",
    "    [Threading.Thread]::Sleep(50)",
    "  }",
    `  if ([IO.File]::ReadAllText(${powershellLiteral(goFile)}) -ne 'go') { exit 1 }`,
    "  $exitDeadline = [DateTime]::UtcNow.AddSeconds(30)",
    "  while (-not $parent.HasExited) { if ([DateTime]::UtcNow -ge $exitDeadline) { exit 1 }; [Threading.Thread]::Sleep(50); $parent.Refresh() }",
    `  $targets=@(${targets.map(powershellLiteral).join(",")})`,
    "  for ($i = 0; $i -lt 40; $i++) {",
    "    try { foreach ($target in $targets) { if ([IO.File]::Exists($target) -or [IO.Directory]::Exists($target)) { RemoveManaged $target } }; exit 0 }",
    "    catch { [Threading.Thread]::Sleep(250) }",
    "  }",
    "  exit 1",
    `} finally { if ($null -ne $parent) { $parent.Dispose() }; if ([IO.Directory]::Exists(${powershellLiteral(handshakeRoot)})) { [IO.Directory]::Delete(${powershellLiteral(handshakeRoot)}, $true) } }`
  ].join("\n");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const child = spawn(
    join(systemRoot, "System32", "cmd.exe"),
    [
      "/d",
      "/s",
      "/c",
      `""${powershell}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}"`
    ],
    // Keep the console host and its cwd outside every planned deletion target.
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: dirname(handshakeRoot)
    }
  );
  let helperFailed = false;
  child.once("error", () => {
    helperFailed = true;
  });
  child.once("exit", () => {
    helperFailed = true;
  });
  try {
    const deadline = performance.now() + 15_000;
    for (;;) {
      if (helperFailed) throw new Error("windows_uninstall_helper_failed");
      const ready = await readFile(readyFile, "utf8").catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (ready === "ready") break;
      if (performance.now() >= deadline) throw new Error("windows_uninstall_helper_start_timeout");
      await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    if (helperFailed) throw new Error("windows_uninstall_helper_failed");
    await atomicText(goFile, "go", 0o600);
    child.unref();
  } catch (error) {
    if (child.pid !== undefined) {
      spawnSync(
        join(systemRoot, "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true, timeout: 5000 }
      );
      child.kill();
    }
    await rm(handshakeRoot, { recursive: true, force: true }).catch(() => undefined);
    if (error instanceof Error && error.message === "windows_uninstall_helper_start_timeout")
      throw error;
    throw new Error("windows_uninstall_helper_failed");
  }
}

export async function uninstallProduct(
  options: { readonly removeConfig?: boolean; readonly purgeState?: boolean } = {},
  dependencies: ManagementDependencies = {}
): Promise<{
  readonly removed: readonly string[];
  readonly statePreserved: boolean;
  readonly deferredProgramRemoval: boolean;
}> {
  const context = await discoverInstalledProduct(dependencies);
  const installRoot = await realpath(await safeManagedRoot(context.installation.installRoot));
  const stateRoot = await realpath(await safeManagedRoot(context.installation.stateRoot));
  const configRoot = await realpath(await safeManagedRoot(context.installation.configRoot)).catch(
    (error: unknown) => {
      if (
        !options.removeConfig &&
        !options.purgeState &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      )
        return resolve(context.installation.configRoot);
      throw error;
    }
  );
  for (const root of [installRoot, stateRoot, configRoot]) {
    if (root === dirname(root)) throw new Error("managed_root_invalid");
  }
  await assertPlainMarker(join(installRoot, "current.json"), "standalone_install_marker_invalid");
  await assertPlainMarker(
    context.statePaths.installationMetadataFile,
    "installation_metadata_marker_invalid"
  );
  const stateMarker = await readInstallationMetadata(context.statePaths.installationMetadataFile);
  const installMarker = await readInstallMarker(installRoot);
  if (
    stateMarker?.installationId !== context.installation.installationId ||
    installMarker.installationId !== context.installation.installationId ||
    (await realpath(installMarker.stateRoot)) !== stateRoot
  ) {
    throw new Error("installation_identity_mismatch");
  }
  const removeConfig = options.removeConfig || options.purgeState;
  if (removeConfig)
    await assertPlainMarker(join(configRoot, "gateway.env"), "config_marker_invalid");
  const retained = [
    ...(!options.purgeState ? [stateRoot] : []),
    ...(!removeConfig ? [configRoot] : [])
  ];
  // A shared root also holds non-program data; remove only known program entries there.
  const programRoots = retained.includes(installRoot)
    ? [
        "versions",
        ".staging",
        "current.json",
        "installation-marker.json",
        userPlatformLayout().launcherFileName
      ].map((name) => join(installRoot, name))
    : [installRoot];
  const configRoots = !removeConfig
    ? []
    : retained.includes(configRoot)
      ? ["gateway.env", "client.env"].map((name) => join(configRoot, name))
      : [configRoot];
  const removed = await existingRemovalTargets(
    [...programRoots, ...configRoots, ...(options.purgeState ? [stateRoot] : [])],
    retained
  );

  if (context.installation.installMode === "system") {
    const run = dependencies.run ?? defaultRun;
    const disabled = await run("systemctl", ["disable", "--now", "slnctrz-mcp.service"]);
    if (disabled.code !== 0) {
      throw new Error(
        `service_disable_failed: ${disabled.stderr.trim() || disabled.stdout.trim() || disabled.code}`
      );
    }
    const unitFile = join(
      dependencies.serviceUnitRoot ?? "/etc/systemd/system",
      "slnctrz-mcp.service"
    );
    await rm(unitFile, { force: true }).catch(() => undefined);
    const reloaded = await run("systemctl", ["daemon-reload"]);
    if (reloaded.code !== 0) throw new Error("service_daemon_reload_failed");
  }

  // Windows may launch through an 8.3 alias while managed roots are canonical paths.
  const executablePath =
    process.platform === "win32" ? await realpath(process.execPath) : process.execPath;
  const deferredProgramRemoval =
    process.platform === "win32" && removed.some((path) => containsPath(path, executablePath));
  if (deferredProgramRemoval) {
    await scheduleWindowsInstallRootRemoval(removed);
  } else {
    for (const path of removed) await rm(path, { recursive: true, force: false });
  }

  return {
    removed: Object.freeze(removed),
    statePreserved: !options.purgeState,
    deferredProgramRemoval
  };
}
