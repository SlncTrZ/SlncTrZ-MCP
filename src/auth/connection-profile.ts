/** Internal connection policy; deliberately separate from MCP SDK AuthInfo. */
import { SAC_TOOL_NAMES } from "../sac/tool-names.js";
import type { ToolNaming } from "../kernel/tool-identity.js";

export type ResultDelivery = "structured" | "full-content";
export function validateResultDelivery(value: unknown): ResultDelivery {
  if (value !== "structured" && value !== "full-content")
    throw new Error("invalid_result_delivery");
  return value;
}
export type SurfaceProfile = "full" | "gateway-only";
export interface AuthenticatedConnection {
  readonly clientId: string;
  readonly grantId: string;
  /** Stable OAuth grant or Host Token identity, not an MCP transport session. */
  readonly connectionId: string;
  readonly scopes: readonly string[];
  readonly resource: string;
  readonly surfaceProfile: SurfaceProfile;
  readonly resultDelivery?: ResultDelivery;
  readonly toolNaming?: ToolNaming;
  /** Absent inherits policy; an empty selection hides all extension tools. */
  readonly providers?: readonly string[];
}
export function validateSurfaceProfile(value: unknown): SurfaceProfile {
  if (value !== "full" && value !== "gateway-only") throw new Error("invalid_surface_profile");
  return value;
}
export function resolveSurfaceProfile(
  grantOverride?: SurfaceProfile,
  clientDefault?: SurfaceProfile
): SurfaceProfile {
  if (grantOverride !== undefined) validateSurfaceProfile(grantOverride);
  if (clientDefault !== undefined) validateSurfaceProfile(clientDefault);
  return grantOverride ?? clientDefault ?? "full";
}
const GATEWAY_BUILTINS = new Set([
  "core.ping",
  "connection.restrict",
  "debate.create",
  "debate.list",
  "debate.join",
  "debate.read",
  "debate.send",
  "debate.wait",
  "debate.stop",
  ...Object.values(SAC_TOOL_NAMES)
]);
/** Apply to both tools/list and dispatch, in addition to existing policy/capability checks.
 * source MUST come from the server registry, never from caller arguments or a name heuristic.
 */
export function isToolVisibleForProfile(
  profile: SurfaceProfile,
  tool: { readonly name: string; readonly source: "builtin" | "provider" }
): boolean {
  validateSurfaceProfile(profile);
  if (tool.source !== "builtin" && tool.source !== "provider") return false;
  return profile === "full" || tool.source === "provider" || GATEWAY_BUILTINS.has(tool.name);
}
