import { describe, expect, it } from "vitest";
import {
  assertRuntimeEnvironmentCompatibleWithRelease,
  listRuntimeEnvironmentIncompatibilities,
  parseClientEnvironmentText,
  parseRuntimeEnvironmentText,
  RUNTIME_ENV_KEY_ORDER,
  RUNTIME_ENV_KEYS,
  serializeRuntimeEnvironment
} from "../../src/standalone/runtime-env-file.js";

describe("runtime environment file", () => {
  it("accepts only the managed runtime allowlist", () => {
    expect(
      parseRuntimeEnvironmentText(
        [
          "SLNCTRZ_HOST=127.0.0.1",
          "SLNCTRZ_PORT=3100",
          "SLNCTRZ_STATE_ROOT=C:\\Users\\Alice\\.slnctrz-mcp",
          ""
        ].join("\n")
      )
    ).toMatchObject({
      SLNCTRZ_HOST: "127.0.0.1",
      SLNCTRZ_PORT: "3100",
      SLNCTRZ_STATE_ROOT: "C:\\Users\\Alice\\.slnctrz-mcp"
    });
  });

  it("blocks rollback to releases that cannot parse configured runtime keys", () => {
    const customHarness = parseRuntimeEnvironmentText(
      "SLNCTRZ_HARNESS_ROOT=/srv/slnctrz-harness\n"
    );
    expect(() => assertRuntimeEnvironmentCompatibleWithRelease(customHarness, "0.2.10")).toThrow(
      "rollback_config_incompatible: SLNCTRZ_HARNESS_ROOT"
    );
    expect(() =>
      assertRuntimeEnvironmentCompatibleWithRelease(customHarness, "0.3.0-rc.1")
    ).not.toThrow();
    expect(() =>
      assertRuntimeEnvironmentCompatibleWithRelease(
        parseRuntimeEnvironmentText("SLNCTRZ_PORT=3100\n"),
        "0.2.10"
      )
    ).not.toThrow();
  });

  it("keeps managed keys strict and case-sensitive", () => {
    expect(() => parseRuntimeEnvironmentText("slnctrz_port=3100\n")).toThrow(
      "gateway_config_unknown_key"
    );
    expect(() => parseRuntimeEnvironmentText("SLNCTRZ_PORT =3100\n")).toThrow(
      "gateway_config_unknown_key"
    );
  });

  it("accepts the configurable access-token lifetime and gates rollback", () => {
    const configured = parseRuntimeEnvironmentText("SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS=3600\n");
    expect(configured.SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS).toBe("3600");
    expect(() => assertRuntimeEnvironmentCompatibleWithRelease(configured, "0.4.12")).toThrow(
      "rollback_config_incompatible: SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS"
    );
    expect(() => assertRuntimeEnvironmentCompatibleWithRelease(configured, "0.4.13")).not.toThrow();
  });

  it("rejects unknown keys", () => {
    expect(() => parseRuntimeEnvironmentText("SLNCTRZ_UNKNOWN=value\n")).toThrow(
      "gateway_config_unknown_key"
    );
  });

  it("parses the static client allowlist", () => {
    expect(
      parseClientEnvironmentText(
        [
          "SLNCTRZ_CLIENT_ID=slnctrz-mcp",
          "SLNCTRZ_CLIENT_SECRET=e908f1cf65b38bb07e9308142fb558e784ab5ab9279074d3",
          "SLNCTRZ_CLIENT_REDIRECT_URIS=https://claude.ai/api/mcp/auth_callback"
        ].join("\n")
      )
    ).toMatchObject({
      SLNCTRZ_CLIENT_ID: "slnctrz-mcp",
      SLNCTRZ_CLIENT_SECRET: "e908f1cf65b38bb07e9308142fb558e784ab5ab9279074d3"
    });
  });

  it("rejects non-client keys from the client allowlist", () => {
    expect(() => parseClientEnvironmentText("SLNCTRZ_HOST=127.0.0.1\n")).toThrow(
      "client_config_unknown_key"
    );
  });

  it("serializes canonical keys in order and preserves the custom harness root", () => {
    expect(new Set(RUNTIME_ENV_KEY_ORDER)).toEqual(RUNTIME_ENV_KEYS);
    const environment = parseRuntimeEnvironmentText(
      [
        "SLNCTRZ_HOST=127.0.0.1",
        "SLNCTRZ_PORT=3100",
        "SLNCTRZ_HARNESS_ROOT=/srv/custom-harness",
        "SLNCTRZ_MAX_DYNAMIC_CLIENTS=2048",
        "SLNCTRZ_POLICY_FILE=/srv/custom-policy.json",
        ""
      ].join("\n")
    );
    const serialized = serializeRuntimeEnvironment(environment);
    expect(serialized).toBe(
      [
        "SLNCTRZ_HOST=127.0.0.1",
        "SLNCTRZ_PORT=3100",
        "SLNCTRZ_MAX_DYNAMIC_CLIENTS=2048",
        "SLNCTRZ_HARNESS_ROOT=/srv/custom-harness",
        "SLNCTRZ_POLICY_FILE=/srv/custom-policy.json",
        ""
      ].join("\n")
    );
    expect(parseRuntimeEnvironmentText(serialized)).toEqual(environment);
  });

  it("lists every configured key that blocks a target release", () => {
    const environment = {
      SLNCTRZ_HARNESS_ROOT: "/srv/custom-harness",
      SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS: "3600"
    };
    expect(listRuntimeEnvironmentIncompatibilities(environment, "0.4.12")).toEqual([
      {
        key: "SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS",
        minimumVersion: "0.4.13",
        targetVersion: "0.4.12"
      }
    ]);
    expect(listRuntimeEnvironmentIncompatibilities(environment, "0.2.10")).toEqual([
      {
        key: "SLNCTRZ_HARNESS_ROOT",
        minimumVersion: "0.3.0",
        targetVersion: "0.2.10"
      },
      {
        key: "SLNCTRZ_ACCESS_TOKEN_TTL_SECONDS",
        minimumVersion: "0.4.13",
        targetVersion: "0.2.10"
      }
    ]);
    expect(listRuntimeEnvironmentIncompatibilities(environment, "0.5.0")).toEqual([]);
  });

  it("rejects line breaks when serializing canonical keys", () => {
    expect(() => serializeRuntimeEnvironment({ SLNCTRZ_PORT: "3100\nSLNCTRZ_HOST=x" })).toThrow(
      "SLNCTRZ_PORT contains a line break"
    );
  });
});
