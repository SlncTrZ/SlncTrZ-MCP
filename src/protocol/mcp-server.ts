/**
 * MCP Server Factory — creates an isolated, principal-bound protocol server per exchange.
 * Wing: protocol | Topic: mcp-server-factory | Updated: 2026-09-09
 *
 * Provenance: PLAN Phases 1, 3, and 6; ARCHITECTURE request isolation; ADR-006 and ADR-009.
 */

import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { exposedToolName } from "../kernel/tool-identity.js";
import { basename, dirname, isAbsolute, join } from "node:path";
import * as z from "zod/v4";
import {
  isToolVisibleForProfile,
  type AuthenticatedConnection,
  type SurfaceProfile,
  type ResultDelivery
} from "../auth/connection-profile.js";
import {
  DebateError,
  DEFAULT_DEBATE_REQUEST_WAIT_MS,
  type DebateService
} from "../debate/index.js";
import type { SacStore } from "../sac/store.js";
import { registerSacTools } from "../sac/tools.js";
import {
  DEFAULT_MAX_EXEC_ARGS,
  HARD_EXEC_OUTPUT_CEILING_BYTES,
  HARD_EXEC_TIMEOUT_CEILING_MS,
  ExecError,
  executeRunCommand,
  startRunCommand,
  type ExecResult
} from "../kernel/exec.js";
import {
  DEFAULT_MAX_EDIT_OPERATIONS,
  type EditOptions,
  type ExactTextEdit,
  EditError,
  editContainedFile
} from "../kernel/fs-edit.js";
import { ExecutionError } from "../kernel/execution.js";
import {
  IMAGE_DISPLAY_GUIDANCE,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_PIXELS,
  readContainedImage
} from "../kernel/fs-image.js";
import { DEFAULT_MAX_READ_BYTES, ReadError, readContainedFile } from "../kernel/fs-read.js";
import { isContainedPath, resolveBoundaryRoot } from "../kernel/fs-boundary.js";
import {
  DEFAULT_MAX_SEARCH_ENTRIES,
  DEFAULT_MAX_SEARCH_RESULTS,
  searchContainedFiles,
  SearchError
} from "../kernel/fs-search.js";
import { type WriteOptions, WriteError, writeContainedFile } from "../kernel/fs-write.js";
import { AdapterError, type ProviderDiagnostic } from "../extension/adapter.js";
import {
  isSeamEnabled,
  recordSeamPrediction,
  resolveSeamPrediction
} from "../extension/prediction-seam.js";
import { toolNameOf } from "../kernel/tool-identity.js";
import { buildAgentHarnessInstructions, type AgentHarness } from "../shared/agent-harness.js";
import { APP_VERSION } from "../shared/build-info.js";
import {
  HARD_MAX_TASK_INSTRUCTIONS_BYTES,
  HARD_MAX_TASK_RESULT_BYTES,
  HARD_MAX_TASK_TITLE_CHARS,
  HARD_MAX_TASK_WAIT_MS,
  TaskRuntimeError,
  type TaskRuntime
} from "../task/runtime.js";

/**
 * Build the machine-readable structuredContent for an extension tool result. When the provider
 * returns a JSON text payload it is decoded and merged alongside `truncated`, so structured-first
 * clients surface the actual result instead of only `{ truncated }`. Non-JSON text falls back to
 * the bare `{ truncated }` marker; the raw text always remains in `content[].text`.
 */
export function buildExtensionStructuredContent(
  text: string,
  truncated: boolean
): Record<string, unknown> {
  const base: Record<string, unknown> = { truncated };
  if (text.length === 0) return base;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { truncated, ...(parsed as Record<string, unknown>) };
    }
  } catch {
    // text is not JSON
  }
  // Non-JSON payload (or a JSON array/scalar): carry the raw result so a structured-first
  // client still surfaces the actual output instead of only { truncated }.
  return { truncated, text };
}
import { type ToolAuditEvent, type ToolAuditSink } from "../observability/tool-audit.js";
import type { MetricsRegistry } from "../observability/metrics.js";
import { observeToolInvocation } from "../observability/tool-invocation.js";
import {
  authorizeKernelCapability,
  authorizeRunKernelCommand,
  createKernelPolicySnapshot,
  KernelPolicyError,
  type AuthenticatedPrincipal,
  type AuthorizedKernelContext,
  type KernelCapability,
  type KernelPolicySnapshot
} from "../policy/kernel-policy.js";
import { HarnessError } from "../context/discovery.js";
import { HARNESS_GUIDANCE, type HarnessRuntime } from "../context/runtime.js";
import {
  contextToken,
  harnessContextShape,
  harnessErrorResult,
  registerHarnessTools,
  HARNESS_TOOLS
} from "./harness-tools.js";
const SERVER_INFO = {
  name: "slnctrz-mcp",
  version: APP_VERSION
} as const;

const NOOP_TOOL_AUDIT: ToolAuditSink = () => undefined;
const COORDINATION_TASK_TOOLS = [
  "task.create",
  "task.list",
  "task.get",
  "task.claim",
  "task.release",
  "task.complete",
  "task.fail",
  "task.cancel"
] as const;
const TASK_MANAGEMENT_TOOLS = ["task.get", "task.wait", "task.cancel"] as const;

function isAuthorizationDenial(error: unknown): boolean {
  if (error instanceof KernelPolicyError) {
    return (
      error.code === "unauthenticated" ||
      error.code === "scope_denied" ||
      error.code === "capability_denied"
    );
  }
  return error instanceof TaskRuntimeError && error.code === "task_forbidden";
}

/** Static gateway metadata surfaced by core.ping so the model can orient itself. */
export interface GatewayInfo {
  readonly version: string;
  readonly buildCommit?: string;
  /** Owner managed config files. These live OUTSIDE the workspace paths (not directly readable). */
  readonly config: {
    readonly policy: string;
    readonly commands: string;
    readonly providers: string;
    readonly audit?: string;
  };
  /** Workspace-relative docs the model should read when they are reachable through core.read. */
  readonly docs: readonly string[];
  /** Optional embedded standalone model guide; surfaced directly by core.ping when no readable file exists. */
  readonly modelGuide?: string;
  /** Product-owned canonical working guidance; never grants capability authority. */
  readonly agentHarness?: AgentHarness;
}

export interface McpServerOptions {
  readonly onToolCall?: (canonicalId: string) => void;
  readonly kernelPolicy?: KernelPolicySnapshot;
  readonly principal?: AuthenticatedPrincipal;
  readonly toolAudit?: ToolAuditSink;
  readonly metrics?: MetricsRegistry;
  /** Public Owner console URL (https://host/owner) for diagnostics/navigation. */
  readonly ownerConsoleUrl?: string;
  /** Static gateway config docs + file locations surfaced by core.ping. */
  readonly gatewayInfo?: GatewayInfo;
  /** Gateway-lifetime in-process task runtime. */
  readonly taskRuntime?: TaskRuntime;
  readonly harnessRuntime?: HarnessRuntime;
  readonly authenticatedConnection?: AuthenticatedConnection;
  readonly debateService?: DebateService;
  readonly sacStore?: SacStore;
  readonly restrictSurfaceProfile?: (profile: SurfaceProfile) => AuthenticatedConnection;
  /**
   * Enable the CyberBrain Prediction Learning seam for mutating provider calls.
   * When undefined, the `SLNCTRZ_PREDICTION_SEAM_ENABLED` environment applies.
   */
  readonly predictionSeam?: boolean;
}

function authorizedContext(
  snapshot: KernelPolicySnapshot,
  principal: AuthenticatedPrincipal | undefined,
  capability: KernelCapability
): AuthorizedKernelContext | undefined {
  try {
    return authorizeKernelCapability(snapshot, principal, capability);
  } catch (error) {
    if (error instanceof KernelPolicyError) return undefined;
    throw error;
  }
}

function autonomousPath(
  baseRoot: string,
  path: string
): { readonly root: string; readonly relPath: string } {
  if (!isAbsolute(path)) return { root: baseRoot, relPath: path };
  return { root: dirname(path), relPath: basename(path) };
}

function emitToolAuditSafely(sink: ToolAuditSink, event: ToolAuditEvent): void {
  try {
    sink(event);
  } catch {
    return;
  }
}

function errorResult(
  error:
    | ReadError
    | SearchError
    | WriteError
    | EditError
    | ExecError
    | KernelPolicyError
    | ExecutionError
    | TaskRuntimeError
) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `${error.code}: ${error.message}` }]
  };
}

function toolAuditResultForError(error: unknown): Exclude<ToolAuditEvent["result"], "success"> {
  return error instanceof ExecutionError
    ? error.code === "cancelled"
      ? "cancelled"
      : "timeout"
    : "error";
}

/** Bucket a requested read path to the bootstrap documentation allowlist (exact or docs/** recurse). */
function isReadAllowed(ctx: AuthorizedKernelContext, path: string): boolean {
  if (ctx.readAllowlist === undefined) return true;
  const normalized = path
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((seg) => seg !== "." && seg !== "")
    .join("/");
  for (const entry of ctx.readAllowlist) {
    if (entry.endsWith("/**")) {
      const prefix = entry.slice(0, -3).replace(/\/+$/, "");
      if (prefix.length === 0 ? true : normalized.startsWith(`${prefix}/`)) return true;
    } else if (normalized === entry) {
      return true;
    }
  }
  return false;
}

/** Read a file, trying each configured read root until one contains the path. */
async function readWithin(
  roots: readonly string[] | undefined,
  fallback: string,
  path: string,
  maxBytes: number,
  signal?: AbortSignal
) {
  const candidates = roots !== undefined && roots.length > 0 ? [...roots] : [fallback];
  let last: ReadError | undefined;
  for (const root of candidates) {
    try {
      return await readContainedFile(root, path, maxBytes, signal === undefined ? {} : { signal });
    } catch (error) {
      if (
        error instanceof ReadError &&
        (error.code === "invalid_path" ||
          error.code === "not_found" ||
          (error.code === "permission_denied" && error.message.includes("Path escapes")))
      ) {
        last = error;
        continue;
      }
      throw error;
    }
  }
  throw last ?? new ReadError("not_found", "File not found");
}

/** Image reads retain the same multi-root policy as text reads. */
async function readImageWithin(
  roots: readonly string[] | undefined,
  fallback: string,
  path: string,
  signal?: AbortSignal
) {
  let last: ReadError | undefined;
  for (const root of roots !== undefined && roots.length > 0 ? roots : [fallback]) {
    try {
      return await readContainedImage(root, path, signal === undefined ? {} : { signal });
    } catch (error) {
      if (
        error instanceof ReadError &&
        (error.code === "invalid_path" ||
          error.code === "not_found" ||
          (error.code === "permission_denied" && error.message.includes("Path escapes")))
      ) {
        last = error;
        continue;
      }
      throw error;
    }
  }
  throw last ?? new ReadError("not_found", "File not found");
}

interface SearchMatchProvenance {
  readonly root: string;
  readonly path: string;
}

interface RestrictedSearchResult {
  readonly matches: readonly string[];
  readonly resolvedMatches: readonly SearchMatchProvenance[];
  readonly scannedEntries: number;
  readonly truncated: boolean;
}

/** Canonicalize one requested Restricted search root and prove it sits under an authorized Path. */
async function resolveRestrictedSearchRoot(
  roots: readonly string[] | undefined,
  fallback: string,
  requested: string
): Promise<string> {
  const authorizedRoots = roots !== undefined && roots.length > 0 ? [...roots] : [fallback];
  const candidates = isAbsolute(requested)
    ? [requested]
    : authorizedRoots.map((root) => join(root, requested));

  for (const candidate of candidates) {
    let requestedReal: string;
    try {
      requestedReal = await resolveBoundaryRoot(candidate);
    } catch {
      continue;
    }
    for (const authorizedRoot of authorizedRoots) {
      let authorizedReal: string;
      try {
        authorizedReal = await resolveBoundaryRoot(authorizedRoot);
      } catch {
        continue;
      }
      if (isContainedPath(authorizedReal, requestedReal)) return requestedReal;
    }
  }
  throw new SearchError("permission_denied", "Search root is not within an authorized Path");
}

/** Search, merging filename matches across configured read roots under one global budget. */
export async function searchWithin(
  roots: readonly string[] | undefined,
  fallback: string,
  pattern: string,
  maxResults: number,
  maxEntries: number,
  options: { readonly root?: string; readonly signal?: AbortSignal } = {}
): Promise<RestrictedSearchResult> {
  const candidates =
    options.root === undefined
      ? roots !== undefined && roots.length > 0
        ? [...roots]
        : [fallback]
      : [await resolveRestrictedSearchRoot(roots, fallback, options.root)];
  const matches: string[] = [];
  const seenMatches = new Set<string>();
  const resolvedMatches: SearchMatchProvenance[] = [];
  let resultCount = 0;
  let scanned = 0;
  let truncated = false;
  const startedAt = Date.now();
  const timeoutMs = 300_000;

  for (const root of candidates) {
    if (resultCount >= maxResults || scanned >= maxEntries) {
      truncated = true;
      break;
    }
    const remainingTimeout = timeoutMs - Math.max(0, Date.now() - startedAt);
    if (remainingTimeout <= 0) {
      throw new ExecutionError("timeout", "Filesystem search timed out");
    }
    const remainingResults = maxResults - resultCount;
    const remainingEntries = maxEntries - scanned;
    const result = await searchContainedFiles(root, pattern, {
      maxResults: remainingResults,
      maxEntries: remainingEntries,
      timeoutMs: remainingTimeout,
      ...(options.signal === undefined ? {} : { signal: options.signal })
    });
    for (const match of result.matches) {
      resolvedMatches.push({ root, path: match });
      resultCount += 1;
      if (!seenMatches.has(match) && matches.length < maxResults) {
        seenMatches.add(match);
        matches.push(match);
      }
    }
    scanned += result.scannedEntries;
    truncated = truncated || result.truncated;
  }
  return { matches, resolvedMatches, scannedEntries: scanned, truncated };
}

/** Write a file, trying each configured write root until one accepts the path. */
async function writeWithin(
  roots: readonly string[] | undefined,
  fallback: string,
  path: string,
  content: string,
  options: WriteOptions
) {
  const candidates = roots !== undefined && roots.length > 0 ? [...roots] : [fallback];
  let last: WriteError | undefined;
  for (const root of candidates) {
    try {
      return await writeContainedFile(root, path, content, options);
    } catch (error) {
      if (
        error instanceof WriteError &&
        (error.code === "invalid_path" ||
          error.code === "not_found" ||
          (error.code === "permission_denied" && error.message.includes("Path escapes")))
      ) {
        last = error;
        continue;
      }
      throw error;
    }
  }
  throw last ?? new WriteError("not_found", "File not found");
}

/** Edit a file, trying each configured write root until one contains the target. */
async function editWithin(
  roots: readonly string[] | undefined,
  fallback: string,
  path: string,
  edits: readonly ExactTextEdit[],
  options: EditOptions
) {
  const candidates = roots !== undefined && roots.length > 0 ? [...roots] : [fallback];
  let last: EditError | undefined;
  for (const root of candidates) {
    try {
      return await editContainedFile(root, path, edits, options);
    } catch (error) {
      if (
        error instanceof EditError &&
        (error.code === "invalid_path" ||
          error.code === "not_found" ||
          (error.code === "permission_denied" && error.message.includes("Path escapes")))
      ) {
        last = error;
        continue;
      }
      throw error;
    }
  }
  throw last ?? new EditError("not_found", "File not found");
}

/** Preserve media/error metadata; supply complete JSON to clients that only consume text. */
export function deliverToolResult<T>(result: T, delivery: ResultDelivery): T {
  if (
    delivery === "structured" ||
    typeof result !== "object" ||
    result === null ||
    !("structuredContent" in result) ||
    result.structuredContent === undefined
  )
    return result;
  const text = JSON.stringify(result.structuredContent);
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  if (content.some((block) => block.type === "text" && block.text === text)) return result;
  return { ...result, content: [...content, { type: "text", text }] };
}

const GATEWAY_ONLY_GUIDANCE =
  "You are connected with the Gateway-only surface profile. Coding/file/media/context/skills/task tools are hidden. Use core.ping, available debate.* and sac.* tools, connection.restrict for OAuth, and owner-enabled provider tools. Provider calls do not require a gateway harness context.";

function providerGuidance(ready: Set<string>, selection?: readonly string[]): string {
  if (!ready.size) return "";
  const names = (selection ?? [...ready]).filter((id) => ready.has(id));
  const namespaces = names
    .slice(0, 16)
    .map((id) => `${id}.*`)
    .join(", ");
  return (
    `Provider namespaces${names.length > 16 ? " (partial)" : ""}: ${namespaces}. Search by namespace if the catalog is grouped or truncated.` +
    (ready.has("cyberbrain")
      ? " CyberBrain (cyberbrain.*) offers knowledge and episodic memory tools subject to your policy."
      : "")
  );
}

/**
 * One bounded line per client per window recording how many tools the connection was offered.
 * Client-side inventory is not observable here, so this is the server half of that comparison.
 */
const TOOL_SURFACE_LOG_WINDOW_MS = 60_000;
const toolSurfaceLogAt = new Map<string, number>();

function logToolSurface(
  clientId: string | undefined,
  surfaceProfile: SurfaceProfile,
  count: number,
  connectionId?: string
): void {
  if (clientId === undefined) return;
  const now = Date.now();
  const key = `${connectionId ?? clientId}|${surfaceProfile}`;
  const previous = toolSurfaceLogAt.get(key);
  if (previous !== undefined && now - previous < TOOL_SURFACE_LOG_WINDOW_MS) return;
  if (toolSurfaceLogAt.size >= 1_024) toolSurfaceLogAt.clear();
  toolSurfaceLogAt.set(key, now);
  process.stderr.write(
    `${JSON.stringify({
      timestamp: new Date(now).toISOString(),
      type: "tools.registered",
      clientId,
      surfaceProfile,
      count
    })}\n`
  );
}

/** Build a fresh MCP server whose tool surface is filtered by principal and policy snapshot. */
export function createMcpServer(options: McpServerOptions = {}): McpServer {
  const surfaceProfile = options.authenticatedConnection?.surfaceProfile ?? "full";
  const fullSurface = surfaceProfile === "full";
  const agentHarness = options.gatewayInfo?.agentHarness;
  const selected = options.authenticatedConnection?.providers;
  const allowed = selected === undefined ? undefined : new Set(selected);
  const configured = (options.kernelPolicy?.extensions ?? []).filter(
    (tool) => !tool.canonicalId.startsWith("sac.") && (!allowed || allowed.has(tool.providerId))
  );
  const runtime = options.kernelPolicy?.extensionRuntime;
  const configuredIds = new Set(configured.map((tool) => tool.providerId));
  const ready = new Set(
    [...configuredIds].filter((id) => runtime?.isReady(id) && runtime.provider(id) !== undefined)
  );
  const offered = configured.filter((tool) => ready.has(tool.providerId));
  const naming = options.authenticatedConnection?.toolNaming ?? "canonical";
  const expose = (name: string) => exposedToolName(name, naming);
  const namingHint =
    naming === "canonical"
      ? ""
      : `Tool names: ${naming}. Call ${expose("core.ping")} first. Documentation uses canonical IDs; always use exact tools/list names, including hash suffixes.`;
  const discovery =
    naming === "canonical"
      ? providerGuidance(ready, selected)
      : [...(selected ?? ready)]
          .filter((id) => ready.has(id))
          .slice(0, 16)
          .map((id) => {
            const example = offered.find((t) => t.providerId === id);
            return example ? `${id}: ${expose(example.canonicalId)}` : id;
          })
          .join(", ");
  const guidance = [namingHint, discovery].filter(Boolean).join("\n");
  const describe = (text: string) =>
    naming === "canonical"
      ? text
      : text.replace(
          /\b(?:core|context|connection|skills|task|media|debate|sac)\.(?:[a-z][a-z_0-9]*|\*)/gu,
          (id) =>
            id.endsWith("*") ? id.replace(".", naming === "underscore" ? "_" : "__") : expose(id)
        );
  const server = new McpServer(SERVER_INFO, {
    instructions: describe(
      fullSurface
        ? [
            agentHarness === undefined ? "" : buildAgentHarnessInstructions(agentHarness),
            options.harnessRuntime === undefined ? "" : HARNESS_GUIDANCE,
            guidance
          ]
            .filter(Boolean)
            .join("\n\n")
        : [GATEWAY_ONLY_GUIDANCE, guidance].filter(Boolean).join("\n\n")
    )
  });
  // All tools, including harness and providers, use the same connection-bound formatter.
  const delivery = options.authenticatedConnection?.resultDelivery ?? "structured";
  let registeredToolCount = 0;
  const registerTool = server.registerTool.bind(server);
  server.registerTool = ((...args: Parameters<typeof server.registerTool>) => {
    registeredToolCount += 1;
    const callback = args[2];
    const config =
      naming === "canonical" || !args[1].description
        ? args[1]
        : { ...args[1], description: describe(args[1].description) };
    return registerTool(
      expose(args[0]),
      config,
      async (...callArgs: Parameters<typeof callback>) => {
        options.onToolCall?.(args[0]);
        return deliverToolResult(await callback(...callArgs), delivery);
      }
    );
  }) as typeof server.registerTool;
  const kernelPolicy =
    options.kernelPolicy ??
    createKernelPolicySnapshot({
      workspaceId: "default"
    });
  const toolAudit = options.toolAudit ?? NOOP_TOOL_AUDIT;
  const seamEnabled =
    (options.predictionSeam ?? isSeamEnabled()) && (!allowed || allowed.has("cyberbrain"));
  const harnessRuntime = options.harnessRuntime;
  const registerBuiltinTool = ((...args: Parameters<typeof server.registerTool>) => {
    const tool = server.registerTool(...args);
    if (!isToolVisibleForProfile(surfaceProfile, { name: args[0], source: "builtin" })) {
      tool.disable();
      registeredToolCount -= 1;
    }
    return tool;
  }) as typeof server.registerTool;
  const harnessActor =
    options.principal === undefined
      ? undefined
      : { principal: options.principal, policy: kernelPolicy };
  if (
    fullSurface &&
    harnessRuntime !== undefined &&
    harnessActor?.principal.scopes.includes("mcp:tools")
  ) {
    registerHarnessTools(server, harnessRuntime, harnessActor, toolAudit, agentHarness);
  }
  const requireHarness = async (
    args: { slnctrzContext?: string | undefined },
    context: ServerContext
  ): Promise<void> => {
    if (!fullSurface || harnessRuntime === undefined) return;
    if (harnessActor === undefined)
      throw new HarnessError("context_required", "Authenticated context is required.");
    try {
      await harnessRuntime.requireContext(harnessActor, contextToken(args, context));
    } catch (error) {
      if (error instanceof HarnessError) throw error;
      throw new HarnessError(
        "context_unavailable",
        "Context could not be verified safely. This operation was not executed."
      );
    }
  };
  const execAuthorization = authorizedContext(kernelPolicy, options.principal, "core.exec");
  const taskRuntime = options.taskRuntime;
  const taskActor =
    taskRuntime === undefined || options.principal === undefined
      ? undefined
      : { clientId: options.principal.clientId, workspaceId: kernelPolicy.workspaceId };
  const taskSurfaceEnabled = taskRuntime !== undefined && taskActor !== undefined;
  const taskStartAvailable = taskSurfaceEnabled && execAuthorization !== undefined;
  const advertisedTaskTools = taskSurfaceEnabled
    ? [
        ...(taskStartAvailable ? ["task.start" as const] : []),
        "task.create" as const,
        "task.list" as const,
        "task.claim" as const,
        "task.release" as const,
        "task.complete" as const,
        "task.fail" as const,
        "task.get" as const,
        "task.wait" as const,
        "task.cancel" as const
      ].sort((left, right) => left.localeCompare(right))
    : [];

  if (
    options.authenticatedConnection !== undefined &&
    options.restrictSurfaceProfile !== undefined
  ) {
    registerBuiltinTool(
      "connection.restrict",
      {
        title: "Restrict Connection Surface",
        description:
          "Permanently reduce this authenticated OAuth grant to Gateway-only. Owner action is required to restore Full.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ profile: z.literal("gateway-only") }).strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          const restricted = options.restrictSurfaceProfile?.(args.profile);
          if (restricted === undefined) {
            return {
              isError: true,
              content: [{ type: "text" as const, text: "connection_profile_unavailable" }]
            };
          }
          return {
            content: [
              {
                type: "text" as const,
                text: `Connection surface restricted to ${restricted.surfaceProfile}`
              }
            ],
            structuredContent: {
              connectionId: restricted.connectionId,
              surfaceProfile: restricted.surfaceProfile
            }
          };
        })
    );
  }

  const connection = options.authenticatedConnection;
  if (options.sacStore !== undefined && connection?.scopes.includes("mcp:tools")) {
    registerSacTools(registerBuiltinTool, options.sacStore, connection.connectionId);
  }
  const debateService = options.debateService;
  const debateConnection = options.authenticatedConnection;
  const debateErrorResult = (error: DebateError) => ({
    isError: true as const,
    content: [{ type: "text" as const, text: `${error.code}: ${error.message}` }]
  });
  const debateAuthSchema = {
    debateId: z.string().min(1),
    participantId: z.string().min(1),
    membershipCredential: z.string().min(1)
  } as const;
  const debateAuth = (args: {
    readonly debateId: string;
    readonly participantId: string;
    readonly membershipCredential: string;
  }) => ({
    debateId: args.debateId,
    participantId: args.participantId,
    membershipCredential: args.membershipCredential,
    connectionId: debateConnection?.connectionId ?? ""
  });

  if (debateService !== undefined && debateConnection !== undefined) {
    registerBuiltinTool(
      "debate.create",
      {
        title: "Create Debate",
        description:
          "Create a durable Debate (2-10 agent seats) and receive an opaque membership credential.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            topic: z.string().min(1),
            nickname: z.string().min(1),
            maxTurns: z.number().int().min(3).max(64),
            maxParticipants: z.number().int().min(2).max(10).optional(),
            finalizerRole: z.enum(["creator", "joiner"])
          })
          .strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const result = debateService.create({
              topic: args.topic,
              nickname: args.nickname,
              connectionId: debateConnection.connectionId,
              maxTurns: args.maxTurns,
              ...(args.maxParticipants === undefined
                ? {}
                : { maxParticipants: args.maxParticipants }),
              finalizerRole: args.finalizerRole
            });
            return {
              content: [{ type: "text" as const, text: JSON.stringify(result) }],
              structuredContent: { debate: result.debate, membership: result.membership }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );

    registerBuiltinTool(
      "debate.list",
      {
        title: "List Debates",
        description:
          "List Debates by status so an agent can discover an Owner-created topic and join it. Defaults to open (waiting, active, paused_timeout). Each item reports seat-aware discovery fields: joined, maxParticipants, joinable, and waitForOwner.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            status: z.enum(["open", "waiting", "active", "all"]).optional(),
            limit: z.number().int().min(1).max(200).optional()
          })
          .strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const debates = debateService.list({
              ...(args.status === undefined ? {} : { status: args.status }),
              ...(args.limit === undefined ? {} : { limit: args.limit }),
              connectionId: debateConnection.connectionId
            });
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ debates }) }],
              structuredContent: { debates: [...debates] }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );

    registerBuiltinTool(
      "debate.join",
      {
        title: "Join Debate",
        description:
          "Join a Debate as another connection-bound participant while seats remain. Fails with debate_full when every seat is taken.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z.object({ debateId: z.string().min(1), nickname: z.string().min(1) }).strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const result = debateService.join({
              debateId: args.debateId,
              nickname: args.nickname,
              connectionId: debateConnection.connectionId
            });
            return {
              content: [{ type: "text" as const, text: JSON.stringify(result) }],
              structuredContent: { debate: result.debate, membership: result.membership }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );

    registerBuiltinTool(
      "debate.read",
      {
        title: "Read Debate",
        description:
          "Read durable Debate state/transcript. Reading the assigned turn acknowledges receipt and starts its response deadline.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...debateAuthSchema,
            afterSequence: z.number().int().nonnegative().optional()
          })
          .strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const result = debateService.read({
              auth: debateAuth(args),
              ...(args.afterSequence === undefined ? {} : { afterSequence: args.afterSequence })
            });
            return {
              content: [{ type: "text" as const, text: JSON.stringify(result) }],
              structuredContent: { ...result }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );

    registerBuiltinTool(
      "debate.send",
      {
        title: "Send Debate Turn",
        description:
          "Commit the assigned Debate turn using expected sequence/participant and a retry-safe clientMessageId.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...debateAuthSchema,
            expectedSequence: z.number().int().nonnegative(),
            expectedTurnParticipantId: z.string().min(1),
            clientMessageId: z.string().min(1),
            content: z.string().min(1)
          })
          .strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const result = debateService.send({
              auth: debateAuth(args),
              expectedSequence: args.expectedSequence,
              expectedTurnParticipantId: args.expectedTurnParticipantId,
              clientMessageId: args.clientMessageId,
              content: args.content
            });
            return {
              content: [{ type: "text" as const, text: JSON.stringify(result) }],
              structuredContent: {
                debate: result.debate,
                message: result.message,
                idempotentReplay: result.idempotentReplay
              }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );

    registerBuiltinTool(
      "debate.wait",
      {
        title: "Wait for Debate",
        description:
          "Wait up to 20 seconds per call (default and maximum). To wait longer, repeat with the last seen afterSequence until your own overall deadline; timedOut only ends this call, not the Debate turn. Stop when the sequence changes, it is your turn, or the Debate ends.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...debateAuthSchema,
            afterSequence: z.number().int().nonnegative(),
            maxWaitMs: z.number().int().positive().max(DEFAULT_DEBATE_REQUEST_WAIT_MS).optional()
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const result = await debateService.wait({
              auth: debateAuth(args),
              afterSequence: args.afterSequence,
              ...(args.maxWaitMs === undefined ? {} : { maxWaitMs: args.maxWaitMs }),
              ...(context.http?.req?.signal === undefined
                ? {}
                : { signal: context.http.req.signal })
            });
            return {
              content: [{ type: "text" as const, text: JSON.stringify(result) }],
              structuredContent: { debate: result.debate, timedOut: result.timedOut }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );

    registerBuiltinTool(
      "debate.stop",
      {
        title: "Stop Debate",
        description: "Stop a Debate as one of its authenticated members.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...debateAuthSchema }).strict()
      },
      async (args) =>
        observeToolInvocation(options.metrics, async () => {
          try {
            const result = debateService.stop({ auth: debateAuth(args) });
            return {
              content: [{ type: "text" as const, text: JSON.stringify(result) }],
              structuredContent: { ...result }
            };
          } catch (error) {
            if (error instanceof DebateError) return debateErrorResult(error);
            throw error;
          }
        })
    );
  }

  registerBuiltinTool(
    "core.ping",
    {
      title: "Gateway Ping",
      description: fullSurface
        ? "Return gateway liveness and the active workspace capability summary. For coding tools, initialize context.bootstrap first."
        : "Return gateway liveness and the active workspace capability summary. Coding tools and harness bootstrap are disabled for this connection profile.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async () =>
      observeToolInvocation(options.metrics, async () => {
        const startedAt = Date.now();
        const kp = options.kernelPolicy;
        const commands = kp?.commandCatalog
          ? kp.commandCatalog.rules.map((rule) =>
              rule.kind === "general"
                ? { command: rule.command }
                : { command: rule.command, subcommands: [...rule.subcommands] }
            )
          : [];
        const workspace = kp
          ? {
              capabilities: fullSurface ? [...kp.capabilities] : [],
              // Gateway-only intentionally does not advertise coding roots or command authority.
              paths: fullSurface ? (kp.readRoots ?? []) : [],
              ...(fullSurface && commands.length > 0 ? { commands } : {})
            }
          : { capabilities: [], paths: [] };
        const gi = options.gatewayInfo;
        const config = gi?.config;
        const docs = gi?.docs ?? [];
        const modelGuide = gi?.modelGuide;
        const productAgentHarness = gi?.agentHarness;
        const docsLabel = fullSurface
          ? docs.length > 0
            ? docs.join(", ")
            : modelGuide === undefined
              ? "(none)"
              : "embedded docs/MODEL_GUIDE.md (structuredContent.modelGuide)"
          : "(none for gateway-only profile)";
        const authorityMode = kp?.authorityMode ?? "restricted";
        const guidance = [
          namingHint,
          describe(
            fullSurface
              ? (harnessRuntime === undefined ? "" : HARNESS_GUIDANCE + " ") +
                  "You are connected to a SlncTrZ-MCP gateway. Active authority mode: " +
                  authorityMode +
                  ". Your capabilities are under workspace.capabilities. In restricted mode, core file tools " +
                  "use configured Paths and core.exec uses the command catalog. In autonomous mode, core tools " +
                  "may use the authority of the gateway OS user outside Paths when the task requires it. " +
                  "To understand the system, read the workspace docs: " +
                  docsLabel +
                  ". In source checkouts, model guidance lives in docs/MODEL_GUIDE.md; standalone builds expose the embedded guide in core.ping structuredContent.modelGuide. " +
                  (productAgentHarness === undefined
                    ? ""
                    : "Canonical SlncTrZ working guidance is available in core.ping structuredContent.agentHarness and is product guidance, not capability authority. ") +
                  "core.search matches files and directories case-insensitively. " +
                  "Gateway config remains owner-managed; do not silently change policy/commands/providers. " +
                  "Use the Owner Console" +
                  (options.ownerConsoleUrl ? ` at ${options.ownerConsoleUrl}` : "") +
                  " for normal configuration changes."
              : GATEWAY_ONLY_GUIDANCE
          )
        ]
          .filter(Boolean)
          .join("\n");
        const extensions = {
          configuredProviders: configuredIds.size,
          readyProviders: ready.size,
          advertisedTools: offered.length,
          unavailableProviders: [...configuredIds].filter((id) => !ready.has(id)),
          ...(kp?.toolCatalogFingerprint === undefined
            ? {}
            : { catalogFingerprint: kp.toolCatalogFingerprint })
        };
        const visibleTaskSurface = fullSurface && taskSurfaceEnabled;
        const managedTasks = {
          enabled: visibleTaskSurface,
          persistence: "in-memory" as const,
          advertisedTools: visibleTaskSurface ? advertisedTaskTools.map(expose) : [],
          runner: {
            canStart: fullSurface && taskStartAvailable,
            visibility: "creator-private" as const,
            tools: visibleTaskSurface
              ? [
                  ...(taskStartAvailable ? ["task.start" as const] : []),
                  ...TASK_MANAGEMENT_TOOLS
                ].map(expose)
              : []
          },
          coordinator: {
            available: visibleTaskSurface,
            visibility: "workspace" as const,
            tools: visibleTaskSurface ? COORDINATION_TASK_TOOLS.map(expose) : []
          }
        };
        const imageReadAvailable =
          fullSurface &&
          authorizedContext(kernelPolicy, options.principal, "core.read") !== undefined;
        const media = {
          advertisedTools: imageReadAvailable ? [expose("media.read_image")] : [],
          images: {
            available: imageReadAvailable,
            requiredCapability: "core.read",
            mimeTypes: ["image/png", "image/jpeg"],
            maxBytes: MAX_IMAGE_BYTES,
            maxPixels: MAX_IMAGE_PIXELS,
            transforms: false,
            validation: "container-headers",
            displayRequiresClientSupport: true,
            displayGuidance: IMAGE_DISPLAY_GUIDANCE
          }
        };
        const text = [
          "SlncTrZ-MCP gateway is online (status: ok).",
          ...(options.ownerConsoleUrl === undefined
            ? []
            : [`Owner console: ${options.ownerConsoleUrl}`]),
          `Workspace: ${JSON.stringify(workspace)}`,
          `Managed tasks: ${JSON.stringify(managedTasks)}`,
          `Media: ${JSON.stringify(media)}`,
          ...(config === undefined
            ? []
            : [`Config files (outside paths): ${JSON.stringify(config)}`]),
          `Docs to read: ${docsLabel}`,
          guidance
        ].join("\n");
        const response = {
          content: [{ type: "text" as const, text }],
          structuredContent: {
            status: "ok",
            surfaceProfile,
            toolNaming: naming,
            ...(options.ownerConsoleUrl === undefined
              ? {}
              : { ownerConsoleUrl: options.ownerConsoleUrl }),
            ...(gi === undefined
              ? {}
              : {
                  gateway: {
                    version: gi.version,
                    name: "slnctrz-mcp",
                    ...(gi.buildCommit === undefined ? {} : { buildCommit: gi.buildCommit })
                  }
                }),
            workspace: { ...workspace, authorityMode: kp?.authorityMode ?? "restricted" },
            extensions,
            managedTasks,
            media,
            ...(!fullSurface || harnessRuntime === undefined
              ? {}
              : {
                  harness: {
                    enabled: true,
                    bootstrapRequired: true,
                    globalRoot: harnessRuntime.root,
                    instructionsFile: join(harnessRuntime.root, "AGENTS.md"),
                    skillsDirectory: join(harnessRuntime.root, "skills"),
                    tools: HARNESS_TOOLS.map(expose),
                    contextPersistence: "in-memory",
                    projectInstructions: "optional",
                    disclosure: "catalog-instructions-resources"
                  }
                }),
            ...(config === undefined ? {} : { config: { ...config } }),
            ...(!fullSurface || docs.length === 0 ? {} : { docs: [...docs] }),
            ...(!fullSurface || modelGuide === undefined ? {} : { modelGuide }),
            ...(!fullSurface || productAgentHarness === undefined
              ? {}
              : { agentHarness: productAgentHarness }),
            guidance
          }
        };
        emitToolAuditSafely(toolAudit, {
          timestamp: new Date().toISOString(),
          requestId: "core.ping",
          clientId: options.principal?.clientId ?? "unknown",
          workspaceId: kernelPolicy.workspaceId,
          toolId: "core.ping",
          riskClass: "read",
          policyVersion: kernelPolicy.version,
          decision: "allow",
          result: "success",
          durationMs: Math.max(0, Date.now() - startedAt)
        });
        return response;
      })
  );

  const readAuthorization = authorizedContext(kernelPolicy, options.principal, "core.read");
  if (readAuthorization !== undefined) {
    registerBuiltinTool(
      "core.read",
      {
        title: "Read File",
        description:
          "Read a strict UTF-8 file. Autonomous mode also accepts absolute paths outside workspace Paths.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape, path: z.string().min(1) })
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          try {
            await requireHarness(args, context);
            const autonomous = readAuthorization.authorityMode === "autonomous";
            if (!autonomous && !isReadAllowed(readAuthorization, args.path)) {
              throw new ReadError(
                "invalid_path",
                "Path is not within the allowed documentation scope"
              );
            }
            const target = autonomousPath(readAuthorization.root, args.path);
            const signal = context.http?.req?.signal;
            const result = autonomous
              ? await readContainedFile(target.root, target.relPath, DEFAULT_MAX_READ_BYTES, {
                  protectSecrets: false,
                  ...(signal === undefined ? {} : { signal })
                })
              : await readWithin(
                  readAuthorization.readRoots,
                  readAuthorization.root,
                  args.path,
                  DEFAULT_MAX_READ_BYTES,
                  signal
                );
            return {
              content: [{ type: "text", text: result.content }],
              structuredContent: {
                path: args.path,
                bytes: result.bytes,
                encoding: result.encoding,
                sha256: result.sha256,
                // Some MCP clients surface structuredContent preferentially; carry the
                // text here too so a read is never reducible to metadata alone.
                content: result.content
              }
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            auditResult = toolAuditResultForError(error);
            if (error instanceof ReadError || error instanceof ExecutionError) {
              return errorResult(error);
            }
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: readAuthorization.clientId,
              workspaceId: readAuthorization.workspaceId,
              toolId: "core.read",
              riskClass: "read",
              policyVersion: readAuthorization.policyVersion,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );
  }

  const imageAuthorization = authorizedContext(kernelPolicy, options.principal, "core.read");
  if (imageAuthorization !== undefined) {
    registerBuiltinTool(
      "media.read_image",
      {
        title: "Read Image",
        description:
          "Read an original PNG/JPEG (4 MiB, 25 megapixels max) under core.read authority. " +
          IMAGE_DISPLAY_GUIDANCE,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape, path: z.string().min(1) }).strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            await requireHarness(args, context);
            const autonomous = imageAuthorization.authorityMode === "autonomous";
            if (!autonomous && !isReadAllowed(imageAuthorization, args.path)) {
              throw new ReadError(
                "invalid_path",
                "Path is not within the allowed documentation scope"
              );
            }
            const target = autonomousPath(imageAuthorization.root, args.path);
            const execution = { signal: context.http?.req?.signal };
            const result = autonomous
              ? await readContainedImage(target.root, target.relPath, {
                  protectSecrets: false,
                  ...(execution.signal === undefined ? {} : { signal: execution.signal })
                })
              : await readImageWithin(
                  imageAuthorization.readRoots,
                  imageAuthorization.root,
                  args.path,
                  execution.signal
                );
            return {
              content: [
                { type: "image" as const, data: result.data, mimeType: result.mimeType },
                { type: "text" as const, text: IMAGE_DISPLAY_GUIDANCE }
              ],
              structuredContent: {
                path: args.path,
                name: basename(args.path),
                bytes: result.bytes,
                mimeType: result.mimeType,
                width: result.width,
                height: result.height,
                sha256: result.sha256,
                transformed: false,
                validation: "container-headers",
                displayGuidance: IMAGE_DISPLAY_GUIDANCE
              }
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (
              error instanceof ReadError &&
              (error.code === "permission_denied" || error.code === "invalid_path")
            )
              auditDecision = "deny";
            auditResult =
              error instanceof ExecutionError && error.code === "cancelled"
                ? "cancelled"
                : error instanceof ExecutionError && error.code === "timeout"
                  ? "timeout"
                  : "error";
            if (error instanceof ReadError || error instanceof ExecutionError) {
              return errorResult(error);
            }
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: imageAuthorization.clientId,
              workspaceId: imageAuthorization.workspaceId,
              toolId: "media.read_image",
              riskClass: "read",
              policyVersion: imageAuthorization.policyVersion,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );
  }

  const searchAuthorization = authorizedContext(kernelPolicy, options.principal, "core.search");
  if (searchAuthorization !== undefined) {
    registerBuiltinTool(
      "core.search",
      {
        title: "Search Files",
        description:
          "Find filenames. Autonomous mode may search any absolute root accessible to the gateway user.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({
          ...harnessContextShape,
          pattern: z.string().min(1),
          root: z.string().optional()
        })
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          try {
            await requireHarness(args, context);
            const autonomous = searchAuthorization.authorityMode === "autonomous";
            const result = autonomous
              ? await searchContainedFiles(args.root ?? searchAuthorization.root, args.pattern, {
                  maxResults: DEFAULT_MAX_SEARCH_RESULTS,
                  maxEntries: DEFAULT_MAX_SEARCH_ENTRIES,
                  timeoutMs: 300_000,
                  protectSecrets: false,
                  ...(context.http?.req?.signal === undefined
                    ? {}
                    : { signal: context.http.req.signal })
                })
              : await searchWithin(
                  searchAuthorization.readRoots,
                  searchAuthorization.root,
                  args.pattern,
                  DEFAULT_MAX_SEARCH_RESULTS,
                  DEFAULT_MAX_SEARCH_ENTRIES,
                  {
                    ...(args.root === undefined ? {} : { root: args.root }),
                    ...(context.http?.req?.signal === undefined
                      ? {}
                      : { signal: context.http.req.signal })
                  }
                );
            const matches = autonomous
              ? [...result.matches]
              : result.matches.filter((match) => isReadAllowed(searchAuthorization, match));
            return {
              content: [
                {
                  type: "text",
                  text: matches.length === 0 ? "(no matches)" : matches.join("\n")
                }
              ],
              structuredContent: {
                count: matches.length,
                matches,
                ...(!autonomous && "resolvedMatches" in result
                  ? { resolvedMatches: result.resolvedMatches }
                  : {}),
                scannedEntries: result.scannedEntries,
                truncated: result.truncated
              }
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            auditResult = toolAuditResultForError(error);
            if (error instanceof SearchError || error instanceof ExecutionError) {
              return errorResult(error);
            }
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: searchAuthorization.clientId,
              workspaceId: searchAuthorization.workspaceId,
              toolId: "core.search",
              riskClass: "read",
              policyVersion: searchAuthorization.policyVersion,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );
  }

  const writeAuthorization = authorizedContext(kernelPolicy, options.principal, "core.write");
  if (writeAuthorization !== undefined) {
    registerBuiltinTool(
      "core.write",
      {
        title: "Write File",
        description:
          "Preview or atomically write one UTF-8 file. Autonomous mode also accepts absolute paths outside workspace Paths.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z.object({
          ...harnessContextShape,
          path: z.string().min(1),
          content: z.string(),
          dryRun: z.boolean().optional(),
          expectedSha256: z
            .string()
            .regex(/^[a-f0-9]{64}$/iu)
            .optional()
        })
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          try {
            await requireHarness(args, context);
            const autonomous = writeAuthorization.authorityMode === "autonomous";
            const target = autonomousPath(writeAuthorization.root, args.path);
            const writeOptions: WriteOptions = {
              ...(args.dryRun === undefined ? {} : { dryRun: args.dryRun }),
              ...(args.expectedSha256 === undefined ? {} : { expectedSha256: args.expectedSha256 }),
              ...(context.http?.req?.signal === undefined
                ? {}
                : { signal: context.http.req.signal }),
              ...(autonomous ? { protectSecrets: false } : {})
            };
            const result = autonomous
              ? await writeContainedFile(target.root, target.relPath, args.content, writeOptions)
              : await writeWithin(
                  writeAuthorization.writeRoots,
                  writeAuthorization.root,
                  args.path,
                  args.content,
                  writeOptions
                );
            return {
              content: [
                {
                  type: "text",
                  text: result.applied ? "write applied" : "dry-run only"
                }
              ],
              structuredContent: result
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (error instanceof WriteError || error instanceof ExecutionError) {
              auditResult =
                error.code === "cancelled"
                  ? "cancelled"
                  : error.code === "timeout"
                    ? "timeout"
                    : "error";
              return errorResult(error);
            }
            auditResult = "error";
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: writeAuthorization.clientId,
              workspaceId: writeAuthorization.workspaceId,
              toolId: "core.write",
              riskClass: "write",
              policyVersion: writeAuthorization.policyVersion,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );
  }

  const editAuthorization = authorizedContext(kernelPolicy, options.principal, "core.edit");
  if (editAuthorization !== undefined) {
    registerBuiltinTool(
      "core.edit",
      {
        title: "Edit File",
        description:
          "Apply exact-match replacements to one UTF-8 file. Autonomous mode also accepts absolute paths outside workspace Paths.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z.object({
          ...harnessContextShape,
          path: z.string().min(1),
          expectedSha256: z.string().regex(/^[a-f0-9]{64}$/iu),
          edits: z
            .array(z.object({ oldText: z.string().min(1), newText: z.string() }))
            .min(1)
            .max(DEFAULT_MAX_EDIT_OPERATIONS),
          dryRun: z.boolean().optional()
        })
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          try {
            await requireHarness(args, context);
            const autonomous = editAuthorization.authorityMode === "autonomous";
            const target = autonomousPath(editAuthorization.root, args.path);
            const editOptions: EditOptions = {
              expectedSha256: args.expectedSha256,
              ...(args.dryRun === undefined ? {} : { dryRun: args.dryRun }),
              ...(context.http?.req?.signal === undefined
                ? {}
                : { signal: context.http.req.signal }),
              ...(autonomous ? { protectSecrets: false } : {})
            };
            const result = autonomous
              ? await editContainedFile(target.root, target.relPath, args.edits, editOptions)
              : await editWithin(
                  editAuthorization.writeRoots,
                  editAuthorization.root,
                  args.path,
                  args.edits,
                  editOptions
                );
            return {
              content: [{ type: "text", text: result.applied ? "edit applied" : "dry-run only" }],
              structuredContent: result
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (error instanceof EditError || error instanceof ExecutionError) {
              auditResult =
                error.code === "cancelled"
                  ? "cancelled"
                  : error.code === "timeout"
                    ? "timeout"
                    : "error";
              return errorResult(error);
            }
            auditResult = "error";
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: editAuthorization.clientId,
              workspaceId: editAuthorization.workspaceId,
              toolId: "core.edit",
              riskClass: "write",
              policyVersion: editAuthorization.policyVersion,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );
  }

  if (execAuthorization !== undefined) {
    registerBuiltinTool(
      "core.exec",
      {
        title: "Execute Command",
        description:
          "Run a command. Restricted mode uses command.json + Paths; autonomous mode uses the gateway user's OS authority.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...harnessContextShape,
            command: z.string().min(1),
            args: z.array(z.string()).max(DEFAULT_MAX_EXEC_ARGS).optional(),
            root: z.string().optional(),
            dryRun: z.boolean().optional(),
            timeoutMs: z.number().int().positive().max(HARD_EXEC_TIMEOUT_CEILING_MS).optional(),
            maxOutputBytes: z
              .number()
              .int()
              .positive()
              .max(HARD_EXEC_OUTPUT_CEILING_BYTES)
              .optional()
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let outcome: ExecResult | undefined;
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "error";
          let auditDecision: "allow" | "deny" = "allow";
          let auditedCommandId: string | undefined;
          try {
            await requireHarness(args, context);
            const authorized = authorizeRunKernelCommand(
              kernelPolicy,
              options.principal,
              args.command,
              (args.args ?? [])[0],
              args.root
            );
            auditedCommandId = authorized.binary;
            const result = await executeRunCommand(
              authorized.binary,
              args.args ?? [],
              authorized.runRoot,
              {
                ...(args.dryRun === undefined ? {} : { dryRun: args.dryRun }),
                ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
                ...(args.maxOutputBytes === undefined
                  ? {}
                  : { maxOutputBytes: args.maxOutputBytes }),
                ...(context.http?.req?.signal === undefined
                  ? {}
                  : { signal: context.http.req.signal })
              }
            );
            outcome = result;
            const text = result.applied
              ? result.exitCode === null
                ? `terminated by signal ${result.signal ?? ""}`
                : `exit ${result.exitCode}`
              : "dry-run only";
            return {
              content: [{ type: "text", text }],
              structuredContent: result
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            if (error instanceof ExecError || error instanceof KernelPolicyError) {
              return errorResult(error);
            }
            throw error;
          } finally {
            if (outcome !== undefined) {
              auditResult = outcome.timedOut
                ? "timeout"
                : outcome.cancelled
                  ? "cancelled"
                  : "success";
            }
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: execAuthorization.clientId,
              workspaceId: execAuthorization.workspaceId,
              toolId: "core.exec",
              riskClass: "execute",
              policyVersion: execAuthorization.policyVersion,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt),
              ...(auditedCommandId === undefined ? {} : { commandId: auditedCommandId })
            });
          }
        })
    );
  }

  if (taskRuntime !== undefined && taskActor !== undefined && execAuthorization !== undefined) {
    registerBuiltinTool(
      "task.start",
      {
        title: "Start Managed Task",
        description:
          "Start one policy-authorized command as an in-process managed task and return immediately with a task id.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...harnessContextShape,
            command: z.string().min(1),
            args: z.array(z.string()).max(DEFAULT_MAX_EXEC_ARGS).optional(),
            root: z.string().optional(),
            timeoutMs: z.number().int().positive().max(HARD_EXEC_TIMEOUT_CEILING_MS).optional(),
            maxOutputBytes: z
              .number()
              .int()
              .positive()
              .max(HARD_EXEC_OUTPUT_CEILING_BYTES)
              .optional()
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "error";
          let auditDecision: "allow" | "deny" = "allow";
          let auditedCommandId: string | undefined;
          try {
            await requireHarness(args, context);
            const authorized = authorizeRunKernelCommand(
              kernelPolicy,
              options.principal,
              args.command,
              (args.args ?? [])[0],
              args.root
            );
            auditedCommandId = authorized.binary;
            const task = await taskRuntime.start(
              taskActor,
              kernelPolicy.version,
              () =>
                startRunCommand(authorized.binary, args.args ?? [], authorized.runRoot, {
                  ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
                  ...(args.maxOutputBytes === undefined
                    ? {}
                    : { maxOutputBytes: args.maxOutputBytes })
                }),
              { commandId: authorized.binary }
            );
            auditResult = "success";
            return {
              content: [{ type: "text", text: `task ${task.taskId} ${task.state}` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            if (
              error instanceof ExecError ||
              error instanceof KernelPolicyError ||
              error instanceof TaskRuntimeError
            ) {
              return errorResult(error);
            }
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.start",
              riskClass: "execute",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt),
              ...(auditedCommandId === undefined ? {} : { commandId: auditedCommandId })
            });
          }
        })
    );
  }

  if (taskRuntime !== undefined && taskActor !== undefined) {
    registerBuiltinTool(
      "task.create",
      {
        title: "Create Coordination Task",
        description:
          "Create one workspace-visible logical task for another authenticated client to claim. This does not execute a process.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...harnessContextShape,
            title: z.string().min(1).max(HARD_MAX_TASK_TITLE_CHARS),
            instructions: z.string().min(1).max(HARD_MAX_TASK_INSTRUCTIONS_BYTES)
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" = "success";
          try {
            await requireHarness(args, context);
            const task = taskRuntime.create(taskActor, args.title, args.instructions);
            return {
              content: [{ type: "text", text: `task ${task.taskId} ${task.state}` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.create",
              riskClass: "write",
              policyVersion: kernelPolicy.version,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.list",
      {
        title: "List Coordination Tasks",
        description: "List logical coordination tasks visible in the current workspace.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape }).strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" = "success";
          try {
            await requireHarness(args, context);
            const tasks = taskRuntime.list(taskActor);
            return {
              content: [{ type: "text", text: `${tasks.length} coordination task(s)` }],
              structuredContent: { tasks }
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.list",
              riskClass: "read",
              policyVersion: kernelPolicy.version,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.claim",
      {
        title: "Claim Coordination Task",
        description: "Atomically claim one available coordination task in the current workspace.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape, taskId: z.string().min(1) }).strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" = "success";
          try {
            await requireHarness(args, context);
            const task = taskRuntime.claim(taskActor, args.taskId);
            return {
              content: [{ type: "text", text: `task ${task.taskId} claimed` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.claim",
              riskClass: "write",
              policyVersion: kernelPolicy.version,
              decision: "allow",
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.release",
      {
        title: "Release Coordination Task",
        description: "Release a coordination task currently claimed by this client.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape, taskId: z.string().min(1) }).strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            await requireHarness(args, context);
            const task = taskRuntime.release(taskActor, args.taskId);
            return {
              content: [{ type: "text", text: `task ${task.taskId} released` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.release",
              riskClass: "write",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.complete",
      {
        title: "Complete Coordination Task",
        description: "Complete a coordination task currently claimed by this client.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...harnessContextShape,
            taskId: z.string().min(1),
            result: z.string().min(1).max(HARD_MAX_TASK_RESULT_BYTES)
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            await requireHarness(args, context);
            const task = taskRuntime.complete(taskActor, args.taskId, args.result);
            return {
              content: [{ type: "text", text: `task ${task.taskId} completed` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.complete",
              riskClass: "write",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.fail",
      {
        title: "Fail Coordination Task",
        description: "Fail a coordination task currently claimed by this client.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...harnessContextShape,
            taskId: z.string().min(1),
            failure: z.string().min(1).max(HARD_MAX_TASK_RESULT_BYTES)
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            await requireHarness(args, context);
            const task = taskRuntime.fail(taskActor, args.taskId, args.failure);
            return {
              content: [{ type: "text", text: `task ${task.taskId} failed` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.fail",
              riskClass: "write",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.get",
      {
        title: "Get Managed Task",
        description:
          "Return a creator-private Runner task or any coordination task visible in the current workspace.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape, taskId: z.string().min(1) }).strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            await requireHarness(args, context);
            const task = taskRuntime.get(taskActor, args.taskId);
            return {
              content: [{ type: "text", text: `task ${task.taskId} ${task.state}` }],
              structuredContent: task
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.get",
              riskClass: "read",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.wait",
      {
        title: "Wait for Managed Task",
        description:
          "Wait for a Runner task up to a bounded request timeout. Cancelling this wait does not cancel the task; coordination tasks use task.get/list instead.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z
          .object({
            ...harnessContextShape,
            taskId: z.string().min(1),
            timeoutMs: z.number().int().positive().max(HARD_MAX_TASK_WAIT_MS).optional()
          })
          .strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            await requireHarness(args, context);
            const waited = await taskRuntime.wait(taskActor, args.taskId, {
              ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
              ...(context.http?.req?.signal === undefined
                ? {}
                : { signal: context.http.req.signal })
            });
            return {
              content: [
                {
                  type: "text",
                  text: waited.waitTimedOut
                    ? `task ${waited.task.taskId} still ${waited.task.state}`
                    : `task ${waited.task.taskId} ${waited.task.state}`
                }
              ],
              structuredContent: {
                ...waited.task,
                waitTimedOut: waited.waitTimedOut
              }
            };
          } catch (error) {
            if (error instanceof HarnessError) {
              auditResult = "error";
              return harnessErrorResult(error);
            }
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            if (error instanceof TaskRuntimeError) {
              auditResult = error.code === "task_wait_cancelled" ? "cancelled" : "error";
              return errorResult(error);
            }
            auditResult = "error";
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.wait",
              riskClass: "read",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );

    registerBuiltinTool(
      "task.cancel",
      {
        title: "Cancel Managed Task",
        description:
          "Cancel a creator-private Runner task, or cancel a coordination task when this client is its creator.",
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false
        },
        inputSchema: z.object({ ...harnessContextShape, taskId: z.string().min(1) }).strict()
      },
      async (args, context) =>
        observeToolInvocation(options.metrics, async () => {
          const startedAt = Date.now();
          let auditResult: "success" | "error" | "cancelled" | "timeout" = "success";
          let auditDecision: "allow" | "deny" = "allow";
          try {
            const task = await taskRuntime.cancel(taskActor, args.taskId);
            return {
              content: [{ type: "text", text: `task ${task.taskId} ${task.state}` }],
              structuredContent: task
            };
          } catch (error) {
            if (isAuthorizationDenial(error)) auditDecision = "deny";
            auditResult = "error";
            if (error instanceof TaskRuntimeError) return errorResult(error);
            throw error;
          } finally {
            emitToolAuditSafely(toolAudit, {
              timestamp: new Date().toISOString(),
              requestId: String(context.mcpReq.id),
              clientId: taskActor.clientId,
              workspaceId: taskActor.workspaceId,
              toolId: "task.cancel",
              riskClass: "execute",
              policyVersion: kernelPolicy.version,
              decision: auditDecision,
              result: auditResult,
              durationMs: Math.max(0, Date.now() - startedAt)
            });
          }
        })
    );
  }

  // The per-exchange kernelPolicy is a resolved, captured snapshot. Register only the
  // authorized tools whose provider was ready in that same runtime generation.
  const extensionRuntime = kernelPolicy.extensionRuntime;
  if (extensionRuntime !== undefined) {
    for (const tool of offered) {
      const provider = extensionRuntime.provider(tool.providerId);
      if (provider === undefined) continue;

      // Surface the provider's real tool description so the model knows what the tool does,
      // plus the owner-provided server description (B) so it knows the server's purpose.
      // Falls back to a generic marker when the provider reports no description.
      const toolDescription = tool.description ?? "Policy-authorized extension tool.";
      const serverDescription = extensionRuntime.registry?.extensions?.find(
        (entry) => entry.id === tool.providerId
      )?.manifest.description;
      const description = serverDescription
        ? `${toolDescription}\n\n[Server: ${serverDescription}]`
        : toolDescription;

      server.registerTool(
        tool.canonicalId,
        {
          title: tool.canonicalId,
          description,
          annotations: {
            readOnlyHint: tool.riskClass === "read",
            destructiveHint: tool.riskClass !== "read",
            idempotentHint: false,
            openWorldHint: tool.riskClass === "network"
          },
          inputSchema: (fullSurface
            ? z.object({ ...harnessContextShape })
            : z.object({})
          ).passthrough()
        },
        async (args, context) =>
          observeToolInvocation(options.metrics, async () => {
            const startedAt = Date.now();
            let auditResult: "success" | "error" | "cancelled" | "timeout" = "error";
            let providerDiagnostic: ProviderDiagnostic | undefined;
            let seamPredictionId: string | undefined;
            try {
              await requireHarness(args, context);
              // Re-check readiness immediately before dispatch. No name, endpoint, command or
              // provider selector is accepted from the caller; only this captured canonical tool.
              if (!extensionRuntime.isReady(tool.providerId)) {
                providerDiagnostic = provider.diagnostic?.();
                return {
                  isError: true,
                  content: [{ type: "text", text: "provider_unavailable" }]
                };
              }
              // Gateway-owned Prediction Learning seam: record the expectation
              // BEFORE the outcome is known. Never throws; undefined skips resolve.
              seamPredictionId = seamEnabled
                ? await recordSeamPrediction(extensionRuntime, {
                    canonicalId: tool.canonicalId,
                    riskClass: tool.riskClass,
                    clientId: options.principal?.clientId ?? "unknown",
                    correlationId: String(context.mcpReq.id),
                    now: new Date(),
                    ...(context.http?.req?.signal === undefined
                      ? {}
                      : { signal: context.http.req.signal })
                  })
                : undefined;
              const result = await provider.invoke(
                toolNameOf(tool.canonicalId),
                Object.fromEntries(
                  Object.entries(args).filter(([key]) => key !== "slnctrzContext")
                ),
                {
                  ...(context.http?.req?.signal === undefined
                    ? {}
                    : { signal: context.http.req.signal })
                }
              );
              providerDiagnostic = result.diagnostic;
              auditResult = result.isError
                ? result.diagnostic?.failureClass === "cancelled"
                  ? "cancelled"
                  : result.text === "provider_timeout"
                    ? "timeout"
                    : "error"
                : "success";
              // Surface the provider's actual payload as machine-readable structuredContent
              // (not just {truncated}) so structured-first clients show the real result.
              const structuredContent = buildExtensionStructuredContent(
                result.text,
                result.truncated
              );
              return {
                isError: result.isError,
                content: [{ type: "text", text: result.text }],
                structuredContent
              };
            } catch (error) {
              if (error instanceof HarnessError) {
                auditResult = "error";
                return harnessErrorResult(error);
              }
              if (error instanceof AdapterError) {
                providerDiagnostic = error.diagnostic ?? provider.diagnostic?.();
                auditResult =
                  error.failureClass === "cancelled"
                    ? "cancelled"
                    : error.code === "provider_timeout"
                      ? "timeout"
                      : "error";
                return { isError: true, content: [{ type: "text", text: error.code }] };
              }
              throw error;
            } finally {
              // Resolve once for returned errors and thrown/cancelled dispatch alike.
              // The bounded seam cannot replace the main provider outcome.
              if (seamPredictionId !== undefined) {
                await resolveSeamPrediction(
                  extensionRuntime,
                  seamPredictionId,
                  auditResult,
                  new Date()
                );
              }
              emitToolAuditSafely(toolAudit, {
                timestamp: new Date().toISOString(),
                requestId: String(context.mcpReq.id),
                clientId: options.principal?.clientId ?? "unknown",
                workspaceId: kernelPolicy.workspaceId,
                toolId: tool.canonicalId,
                providerId: tool.providerId,
                canonicalToolId: tool.canonicalId,
                ...(providerDiagnostic === undefined
                  ? {}
                  : {
                      correlationId: providerDiagnostic.correlationId,
                      providerFailureClass: providerDiagnostic.failureClass,
                      recoveryState: providerDiagnostic.recoveryState
                    }),
                riskClass: tool.riskClass,
                policyVersion: kernelPolicy.version,
                decision: "allow",
                result: auditResult,
                durationMs: Math.max(0, Date.now() - startedAt)
              });
            }
          })
      );
    }
  }

  logToolSurface(
    options.principal?.clientId,
    surfaceProfile,
    registeredToolCount,
    options.authenticatedConnection?.connectionId
  );

  return server;
}
