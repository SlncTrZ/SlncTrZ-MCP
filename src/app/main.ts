/**
 * Application Bootstrap — composes and starts the public MCP data plane.
 * Wing: app | Topic: process-bootstrap | Updated: 2026-10-05 12:49
 *
 * Provenance: PLAN Phases 1-3, Phase 8, ADR-012, ADR-015, and ADR-008.
 */

import { HarnessRuntime } from "../context/runtime.js";
import { ensureHarnessLayout } from "../context/provisioning.js";

import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { InMemoryServerEventBus } from "@modelcontextprotocol/server";
import { createDynamicClientFileStore } from "../auth/dynamic-client-store.js";
import { HostTokenStore } from "../auth/host-token-store.js";
import { OAuthService } from "../auth/oauth-service.js";
import { createSqliteOAuthGrantStore } from "../auth/oauth-grant-store.js";
import { OwnerConnectionService } from "../auth/owner-connection-service.js";
import { resolveOwnerSecret } from "../auth/owner-secret-store.js";
import {
  createStaticClientRedirectStore,
  MAX_STATIC_CLIENT_REDIRECT_URIS
} from "../auth/static-client-redirect-store.js";
import {
  createJsonLineAuthAuditSink,
  createJournalAuthAuditSink
} from "../observability/auth-audit.js";
import { createAuditJournal } from "../observability/audit-journal.js";
import { createMetricsRegistry } from "../observability/metrics.js";
import {
  consumeGatewayLifecycleIntent,
  type GatewayLifecycleReason
} from "../observability/lifecycle-observability.js";
import { createSqliteAuditSink } from "../observability/sqlite-audit.js";
import { createSqliteUsageStore, type SqliteUsageStore } from "../observability/sqlite-usage.js";
import { createSafeUsageObserver, NOOP_USAGE_OBSERVER } from "../observability/usage-types.js";
import {
  createJsonLineToolAuditSink,
  createJournalToolAuditSink
} from "../observability/tool-audit.js";
import { createDebateService } from "../debate/index.js";
import { SacLifecycleManager } from "../sac/lifecycle.js";
import { SacStore } from "../sac/store.js";
import { createExtensionRuntimeCatalog } from "../extension/runtime.js";
import { compilePolicyDocument, loadPolicyDocument } from "../policy/policy-config.js";
import { buildActivePolicySnapshot, type ActivePolicySnapshot } from "../policy/policy-snapshot.js";
import { createPolicySnapshotStore, type PolicySnapshotLoader } from "../policy/policy-store.js";
import {
  createJsonLinePolicyAuditSink,
  createJournalPolicyAuditSink,
  type PolicyAuditSink
} from "../observability/policy-audit.js";
import { createControlPlaneServer, listenControlPlane } from "../control-plane/server.js";
import {
  ensureManagedStateLayout,
  ensureRuntimeWorkspacePolicy,
  loadCommandCatalogState,
  managedStatePaths,
  resolveApplicationRoot
} from "../owner/managed-state.js";
import { createPolicyMutationService } from "../owner/policy-mutation.js";
import { createMcpCredentialStore } from "../owner/mcp-credential-store.js";
import { createMcpProviderService } from "../owner/mcp-provider-service.js";
import { createMcpOwnerOrchestrator } from "../owner/mcp-owner-orchestrator.js";
import { createMcpProviderStore } from "../owner/mcp-provider-store.js";
import { createOwnerWebConsole } from "../owner/web-console.js";
import { extractCanonicalAgentHarness } from "../shared/agent-harness.js";
import { APP_VERSION, BUILD_COMMIT } from "../shared/build-info.js";
import { isStandaloneSeaRuntime, readStandaloneTextAsset } from "../standalone/assets.js";
import { createTaskRuntime } from "../task/runtime.js";
import { readRuntimeConfig, type RuntimeConfig } from "./config.js";
import { createGatewayServer, listenGateway } from "./http-server.js";

export interface BootstrapDependencies {
  readonly config?: RuntimeConfig;
  readonly listenControlPlane?: typeof listenControlPlane;
  readonly listenGateway?: typeof listenGateway;
  readonly shutdownTimeoutMs?: number;
}

export interface ApplicationLifecycle {
  shutdown(reason?: GatewayLifecycleReason): Promise<void>;
}

const DEFAULT_APPLICATION_SHUTDOWN_TIMEOUT_MS = 5_000;

function closeServerBounded(server: Server, timeoutMs: number): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections();
      finish();
    }, timeoutMs);
    timer.unref();
    server.close(() => finish());
  });
}

async function boundedCleanup(work: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      work.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      })
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Compose and start both listeners. Importing this module has no startup side effect. */
export async function bootstrap(
  dependencies: BootstrapDependencies = {}
): Promise<ApplicationLifecycle> {
  const config = dependencies.config ?? readRuntimeConfig();
  const shutdownTimeoutMs =
    dependencies.shutdownTimeoutMs ?? DEFAULT_APPLICATION_SHUTDOWN_TIMEOUT_MS;
  if (!Number.isSafeInteger(shutdownTimeoutMs) || shutdownTimeoutMs <= 0) {
    throw new RangeError("Application shutdown timeout must be a positive safe integer");
  }
  const startControlPlane = dependencies.listenControlPlane ?? listenControlPlane;
  const startGateway = dependencies.listenGateway ?? listenGateway;
  const statePaths = managedStatePaths(config.stateRoot);
  await ensureManagedStateLayout(statePaths);
  const sqliteAudit = createSqliteAuditSink(statePaths.auditDatabaseFile);
  let usageStore: SqliteUsageStore | undefined;
  try {
    usageStore = createSqliteUsageStore(statePaths.usageDatabaseFile, {
      onError: (error) =>
        console.error(`[usage-sqlite] ${error instanceof Error ? error.message : "persist failed"}`)
    });
  } catch (error) {
    console.error(`[usage-sqlite] ${error instanceof Error ? error.message : "unavailable"}`);
  }
  const usageObserver =
    usageStore === undefined
      ? NOOP_USAGE_OBSERVER
      : createSafeUsageObserver(usageStore, (error) =>
          console.error(`[usage] ${error instanceof Error ? error.message : "observer failed"}`)
        );
  let sqliteClosed = false;
  const closeAudit = (): void => {
    if (sqliteClosed) return;
    sqliteClosed = true;
    sqliteAudit.close();
  };
  const auditJournal = createAuditJournal({
    capacity: 1_000,
    persist: (event) => sqliteAudit.append(event),
    onPersistError: (error) =>
      console.error(`[audit-sqlite] ${error instanceof Error ? error.message : "persist failed"}`)
  });
  const startupIntent = await consumeGatewayLifecycleIntent(statePaths.lifecycleIntentFile).catch(
    () => {
      console.error("[lifecycle] restart intent unavailable");
      return undefined;
    }
  );
  const ownerSecret = await resolveOwnerSecret({
    secretFile: statePaths.ownerPassphraseFile,
    ...(config.ownerSecretHash === undefined ? {} : { environmentHash: config.ownerSecretHash })
  });
  const ownerSecretHash = ownerSecret.ownerSecretHash;
  if (ownerSecret.source === "migrated") {
    // Env-hash-only state (no plaintext recovery file) was migrated to a fresh plaintext file.
    // This is a degraded/migration state surfaced loudly, never silently treated as normal.
    console.error(
      "[owner-secret] owner_secret_migrated_from_environment_hash: " +
        `generated a fresh recoverable Owner Passphrase at ${ownerSecret.recoveryFile ?? statePaths.ownerPassphraseFile}; ` +
        "the previous passphrase represented only by SLNCTRZ_OWNER_SECRET_HASH no longer authenticates."
    );
  }
  const mcpCredentialStore = createMcpCredentialStore(statePaths.mcpCredentialsDirectory);
  const mcpProviderStore = createMcpProviderStore(statePaths.mcpProvidersFile);
  // Product setup owns schema migration. Runtime may create a missing default only for
  // source/developer bootstrap; an existing legacy/corrupt policy fails closed without rewrite.
  if (config.policyFile === undefined) {
    await ensureRuntimeWorkspacePolicy({ paths: statePaths, root: resolveApplicationRoot() });
  }
  const metrics = config.telemetryEnabled ? createMetricsRegistry() : undefined;
  let issuer: URL;
  try {
    issuer = new URL(config.publicMcpUrl.origin);
  } catch {
    throw new Error("Invalid issuer URL");
  }
  const dynamicClientStore = createDynamicClientFileStore(
    join(statePaths.root, "oauth-clients.json"),
    config.maxDynamicClients
  );
  const staticRedirectStore = createStaticClientRedirectStore(statePaths.oauthStaticRedirectsFile);
  const oauthGrantStore = createSqliteOAuthGrantStore(statePaths.oauthGrantsDatabaseFile);
  const ownerConnections = new OwnerConnectionService(oauthGrantStore);
  const hostTokens = new HostTokenStore(statePaths.hostTokensDatabaseFile);
  let debateService: ReturnType<typeof createDebateService> | undefined;
  let chat: SacStore | undefined;
  try {
    const sacStore = new SacStore(statePaths.sacDatabaseFile);
    chat = sacStore;
    const sacLifecycle = new SacLifecycleManager(sacStore);
    const debates = createDebateService(statePaths.debateDatabaseFile, {
      pickupTimeoutMs: config.debatePickupTimeoutMs,
      responseTimeoutMs: config.debateResponseTimeoutMs
    });
    debateService = debates;
    const staticClient =
      config.staticClient === undefined
        ? undefined
        : {
            ...config.staticClient,
            redirectUris: [
              ...new Set([
                ...config.staticClient.redirectUris,
                ...staticRedirectStore.load(config.staticClient.clientId)
              ])
            ]
          };
    if (
      staticClient !== undefined &&
      staticClient.redirectUris.length > MAX_STATIC_CLIENT_REDIRECT_URIS
    ) {
      throw new Error("Static OAuth client redirect capacity exceeded");
    }
    const oauthService = new OAuthService({
      issuer,
      resource: config.publicMcpUrl,
      ownerSecretHash,
      maxDynamicClients: config.maxDynamicClients,
      accessTokenTtlSeconds: config.accessTokenTtlSeconds,
      audit: createJournalAuthAuditSink(auditJournal, createJsonLineAuthAuditSink(), metrics),
      dynamicClientStore,
      grantStore: oauthGrantStore,
      ...(staticClient === undefined ? {} : { staticClient, staticRedirectStore })
    });
    const loadActivePolicy = async (policyFile: string): Promise<ActivePolicySnapshot> => {
      const document = await loadPolicyDocument(policyFile);
      const managedProviderRecords = await mcpProviderStore.list();
      const enabledManagedProviders = managedProviderRecords
        .filter((provider) => provider.enabled)
        .map((provider) => provider.manifest);
      const commandCatalogState = await loadCommandCatalogState(
        statePaths,
        resolveApplicationRoot()
      );
      if (commandCatalogState.status !== "ready") {
        console.error(
          `[command-catalog] ${commandCatalogState.errorCode}: ${commandCatalogState.path}` +
            (commandCatalogState.status === "invalid" ? `: ${commandCatalogState.message}` : "")
        );
      }
      const compiled = await compilePolicyDocument(
        document,
        commandCatalogState.status === "ready" ? commandCatalogState.catalog : undefined,
        enabledManagedProviders
      );
      const runtime = await createExtensionRuntimeCatalog(
        compiled.extensionRegistry,
        metrics,
        (refs) => mcpCredentialStore.resolve(refs)
      );
      return buildActivePolicySnapshot(compiled, runtime);
    };
    const policyAudit: PolicyAuditSink = createJournalPolicyAuditSink(
      auditJournal,
      createJsonLinePolicyAuditSink(),
      metrics
    );
    const explicitPolicyFile = config.policyFile;
    const policyFile = explicitPolicyFile ?? statePaths.policyFile;
    const loader: PolicySnapshotLoader = async () => loadActivePolicy(policyFile);
    const initial = await loader();
    const mcpEventBus = new InMemoryServerEventBus((error) => console.error(error.message));
    const policyStore = createPolicySnapshotStore(loader, initial, {
      audit: policyAudit,
      onActivated: (previous, active) => {
        if (previous.toolCatalogFingerprint !== active.toolCatalogFingerprint) {
          mcpEventBus.publish({ kind: "tools_list_changed" });
        }
      }
    });
    policyAudit({
      timestamp: new Date().toISOString(),
      eventType: "policy_compile",
      actorKind: "startup",
      previousVersion: initial.version,
      candidateVersion: initial.version,
      activeVersion: initial.version,
      result: "activated",
      riskIncrease: false,
      workspaceCount: 1,
      bindingCount: 0,
      durationMs: 0
    });
    const policyMutation = createPolicyMutationService({ policyFile, policyStore });
    const mcpProviderService = createMcpProviderService({
      store: mcpProviderStore,
      policyStore,
      isActiveProviderReady: (providerId, activeVersion) => {
        const active = policyStore.capture();
        if (active.version !== activeVersion) return false;
        const status = active.extensionStatus?.().find((entry) => entry.providerId === providerId);
        return status?.state === "ready" && status.health === "ready";
      },
      resolveCredentials: (refs) => mcpCredentialStore.resolve(refs)
    });
    const mcpOrchestrator = createMcpOwnerOrchestrator({
      credentials: mcpCredentialStore,
      providers: mcpProviderService
    });
    const ownerWeb = config.ownerWebEnabled
      ? createOwnerWebConsole({
          ownerSecretHash,
          policyStore,
          statePaths,
          mutation: policyMutation,
          mcpProviders: mcpProviderService,
          mcpCredentials: mcpCredentialStore,
          mcpOrchestrator,
          connections: ownerConnections,
          hostTokens,
          reloadClients: () => oauthService.reloadClientsByOwner(),
          debates,
          sac: sacLifecycle,
          secureCookies: config.publicMcpUrl.protocol === "https:",
          ...(usageStore === undefined ? {} : { usage: usageStore }),
          productInfo: {
            version: APP_VERSION,
            buildCommit: BUILD_COMMIT,
            stateRoot: statePaths.root,
            ownerPassphraseFile: statePaths.ownerPassphraseFile
          }
        })
      : undefined;
    const standaloneRuntime = isStandaloneSeaRuntime();
    const standaloneModelGuide = standaloneRuntime
      ? readStandaloneTextAsset("docs/MODEL_GUIDE.md")
      : undefined;
    const applicationRoot = resolveApplicationRoot();
    const agentHarnessSource = standaloneRuntime
      ? readStandaloneTextAsset("PRODUCT_AGENT_HARNESS.md")
      : await readFile(join(applicationRoot, "PRODUCT_AGENT_HARNESS.md"), "utf8");
    if (agentHarnessSource === undefined) throw new Error("agent_harness_missing");
    const agentHarness = extractCanonicalAgentHarness(agentHarnessSource);
    const harnessRoot = config.harnessRoot ?? join(statePaths.root, "harness");
    await ensureHarnessLayout(harnessRoot);
    const harnessRuntime = new HarnessRuntime(harnessRoot, Date.now, usageObserver);
    const toolAudit = createJournalToolAuditSink(auditJournal, createJsonLineToolAuditSink());
    const taskRuntime = createTaskRuntime({
      onRunnerTerminal: (event) =>
        toolAudit({
          timestamp: event.completedAt,
          requestId: `task:${event.taskId}`,
          clientId: event.clientId,
          workspaceId: event.workspaceId,
          toolId: "task.runner.terminal",
          riskClass: "execute",
          policyVersion: event.policyVersion,
          decision: "allow",
          result:
            event.state === "completed"
              ? "success"
              : event.state === "timed_out"
                ? "timeout"
                : event.state === "cancelled"
                  ? "cancelled"
                  : "error",
          durationMs: event.durationMs,
          ...(event.commandId === undefined ? {} : { commandId: event.commandId })
        })
    });
    const server = createGatewayServer({
      oauthService,
      hostTokens,
      policyStore,
      ...(config.ownerWebEnabled ? { ownerConsoleUrl: `${config.publicMcpUrl.origin}/` } : {}),
      gatewayInfo: {
        version: APP_VERSION,
        buildCommit: BUILD_COMMIT,
        config: {
          policy: statePaths.policyFile,
          commands: statePaths.commandCatalogFile,
          providers: statePaths.mcpProvidersFile,
          audit: statePaths.auditDatabaseFile
        },
        docs: standaloneRuntime
          ? []
          : ["PRODUCT_AGENT_HARNESS.md", "docs/MODEL_GUIDE.md", "MCP_SERVERS.md"],
        ...(standaloneModelGuide === undefined ? {} : { modelGuide: standaloneModelGuide }),
        agentHarness
      },
      ...(ownerWeb === undefined ? {} : { ownerWeb }),
      toolAudit,
      usageObserver,
      ...(metrics === undefined ? {} : { metrics }),
      mcpEventBus,
      taskRuntime,
      harnessRuntime,
      debateService: debates,
      sacStore,
      allowedHostnames: config.allowedHostnames,
      allowedOriginHostnames: config.allowedOriginHostnames,
      onError: (error) => console.error(error.message)
    });
    const controlServer = createControlPlaneServer({
      ownerSecretHash,
      oauthService,
      policyStore,
      connections: ownerConnections,
      hostTokens,
      reloadClients: () => oauthService.reloadClientsByOwner(),
      auditJournal,
      gatewayInfo: { version: APP_VERSION, buildCommit: BUILD_COMMIT },
      ...(metrics === undefined ? {} : { metrics }),
      onError: (error) => console.error(error.message)
    });
    let shutdownPromise: Promise<void> | undefined;
    const lifecycle: ApplicationLifecycle = Object.freeze({
      shutdown(reason: GatewayLifecycleReason = "requested") {
        if (shutdownPromise !== undefined) return shutdownPromise;
        shutdownPromise = (async () => {
          auditJournal.append({
            timestamp: new Date().toISOString(),
            category: "lifecycle",
            capabilityId: "gateway.shutdown",
            lifecycleReason: reason,
            result: reason === "startup_failure" ? "error" : "success"
          });
          // close() immediately stops new TCP accepts while allowing in-flight requests to drain.
          const gatewayClosing = closeServerBounded(server, shutdownTimeoutMs);
          const controlClosing = closeServerBounded(controlServer, shutdownTimeoutMs);

          await taskRuntime.shutdown({ timeoutMs: shutdownTimeoutMs });
          await Promise.all([gatewayClosing, controlClosing]);

          const active = policyStore.capture();
          active.retire?.();
          if (active.stop !== undefined) {
            await boundedCleanup(active.stop(), shutdownTimeoutMs);
          }
          debates.close();
          sacStore.close();
          oauthGrantStore.close();
          hostTokens.close();
          closeAudit();
          usageStore?.close();
        })();
        return shutdownPromise;
      }
    });

    let controlAddress;
    let address;
    try {
      controlAddress = await startControlPlane(controlServer, {
        host: config.controlHost,
        port: config.controlPort
      });
      address = await startGateway(server, { host: config.host, port: config.port });
    } catch (error) {
      auditJournal.append({
        timestamp: new Date().toISOString(),
        category: "lifecycle",
        capabilityId: "gateway.startup",
        ...(startupIntent === undefined ? {} : { correlationId: startupIntent.correlationId }),
        lifecycleReason: "startup_failure",
        result: "error"
      });
      await lifecycle.shutdown("startup_failure");
      throw error;
    }

    auditJournal.append({
      timestamp: new Date().toISOString(),
      category: "lifecycle",
      capabilityId: "gateway.startup",
      ...(startupIntent === undefined
        ? {}
        : {
            correlationId: startupIntent.correlationId,
            lifecycleReason: startupIntent.reason
          }),
      result: "success"
    });
    console.log(`SlncTrZ-MCP listening on http://${address.host}:${address.port}/mcp`);
    console.log(
      `SlncTrZ-MCP control plane listening on http://${controlAddress.host}:${controlAddress.port}`
    );
    return lifecycle;
  } catch (error) {
    chat?.close();
    debateService?.close();
    hostTokens.close();
    throw error;
  }
}
