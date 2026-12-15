import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  existsSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createSqliteOAuthGrantStore,
  validateConnectionLabel
} from "../../src/auth/oauth-grant-store.js";
import { OAuthService } from "../../src/auth/oauth-service.js";
import { createOwnerSecretHash } from "../../src/auth/owner-verifier.js";
import { createDynamicClientFileStore } from "../../src/auth/dynamic-client-store.js";
import { OwnerConnectionService } from "../../src/auth/owner-connection-service.js";
import {
  isToolVisibleForProfile,
  resolveSurfaceProfile
} from "../../src/auth/connection-profile.js";

const OWNER = "test-owner-password";
const HASH = createOwnerSecretHash(OWNER);
const RESOURCE = new URL("https://mcp.example.com/mcp");
const REDIRECT = "https://client.example.com/callback";
const directories: string[] = [];
const stores: ReturnType<typeof createSqliteOAuthGrantStore>[] = [];
function fixture(
  options: {
    maxTokens?: number;
    maxRefreshHistory?: number;
    refreshRotationGraceSeconds?: number;
  } = {}
) {
  const directory = mkdtempSync(join(tmpdir(), "oauth-grants-"));
  directories.push(directory);
  const path = join(directory, "oauth-grants.sqlite3");
  let now = 1000;
  const open = (accessTokenTtlSeconds = 900) => {
    const store = createSqliteOAuthGrantStore(path, options);
    stores.push(store);
    const service = new OAuthService({
      issuer: new URL("https://mcp.example.com"),
      resource: RESOURCE,
      ownerSecretHash: HASH,
      now: () => now,
      grantStore: store,
      accessTokenTtlSeconds,
      ...(options.refreshRotationGraceSeconds === undefined
        ? {}
        : { refreshRotationGraceSeconds: options.refreshRotationGraceSeconds }),
      dynamicClientStore: createDynamicClientFileStore(join(directory, "oauth-clients.json"), 10)
    });
    const owner = new OwnerConnectionService(store, () => now);
    return { store, service, owner };
  };
  return {
    ...open(),
    open,
    directory,
    path,
    advance: (seconds: number) => {
      now += seconds;
    }
  };
}
function register(service: OAuthService) {
  return service.registerClient({ redirect_uris: [REDIRECT] }).client_id;
}
function issue(service: OAuthService, clientId: string, profile?: "full" | "gateway-only") {
  const verifier = "a".repeat(43);
  const pending = service.beginAuthorization({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: service.pkceChallenge(verifier),
    code_challenge_method: "S256",
    resource: RESOURCE.href
  });
  const redirect = service.approveAuthorization(pending.transactionId, OWNER, profile);
  return service.exchangeAuthorizationCode({
    grant_type: "authorization_code",
    code: redirect.searchParams.get("code") ?? "",
    client_id: clientId,
    redirect_uri: REDIRECT,
    resource: RESOURCE.href,
    code_verifier: verifier
  });
}
function refresh(service: OAuthService, clientId: string, token: string) {
  return service.exchangeRefreshToken({
    grant_type: "refresh_token",
    client_id: clientId,
    resource: RESOURCE.href,
    refresh_token: token
  });
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe("durable OAuth grants and profiles", () => {
  it.each([300, 3600])("retries use persisted expiry after restart with TTL %i", (ttl) => {
    const f = fixture();
    const client = register(f.service);
    const original = issue(f.service, client);
    const rotated = refresh(f.service, client, original.refresh_token);
    f.store.close();
    f.advance(10);
    const reopened = f.open(ttl);
    const replay = refresh(reopened.service, client, original.refresh_token);
    expect(replay).toEqual({ ...rotated, expires_in: 890 });
    expect(refresh(reopened.service, client, replay.refresh_token).expires_in).toBe(ttl);
  });

  it("isolates provider choices per grant across restart, including explicit none", async () => {
    const f = fixture();
    const client = register(f.service);
    const first = issue(f.service, client);
    const other = issue(f.service, client);
    const connection = await f.service.authenticateConnection(first.access_token);
    f.owner.setProviders(connection.grantId, ["cyberbrain"]);
    f.owner.setToolNaming(connection.grantId, "double-underscore");
    f.store.close();
    const reopened = f.open();
    const current = () => reopened.service.authenticateConnection(first.access_token);
    expect((await current()).providers).toEqual(["cyberbrain"]);
    expect((await current()).toolNaming).toBe("double-underscore");
    reopened.owner.setToolNaming(connection.grantId, "canonical");
    expect((await current()).toolNaming ?? "canonical").toBe("canonical");
    expect(
      (await reopened.service.authenticateConnection(other.access_token)).providers
    ).toBeUndefined();
    expect(() => reopened.owner.setProviders(connection.grantId, ["*"])).toThrow();
    reopened.owner.setProviders(connection.grantId, []);
    expect((await current()).providers).toEqual([]);
    reopened.owner.setProviders(connection.grantId, null);
    expect((await current()).providers).toBeUndefined();
  });
  it("repairs an unreleased v4 database without resurrecting retired tokens", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client, "gateway-only");
    f.store.close();
    const db = new DatabaseSync(f.path);
    try {
      db.exec("ALTER TABLE tokens ADD COLUMN supersededAt INTEGER; PRAGMA user_version=4;");
      db.prepare("UPDATE tokens SET supersededAt=1000 WHERE kind='refresh'").run();
    } finally {
      db.close();
    }
    f.advance(61);
    const reopened = f.open();
    expect(() => refresh(reopened.service, client, token.refresh_token)).toThrow();
    await expect(reopened.service.verifyAccessToken(token.access_token)).rejects.toThrow();
    const inspect = new DatabaseSync(f.path, { readOnly: true });
    try {
      expect(inspect.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      expect(
        inspect
          .prepare("PRAGMA table_info(tokens)")
          .all()
          .some((row) => row.name === "supersededAt")
      ).toBe(false);
    } finally {
      inspect.close();
    }
  });

  it("does not resurrect a successor that was rotated before an ancestor retry", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    const first = refresh(f.service, client, token.refresh_token);
    const second = refresh(f.service, client, first.refresh_token);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
    expect(await f.service.verifyAccessToken(second.access_token)).toBeDefined();
  });

  it("preserves the current credential if bounded history is full", async () => {
    const f = fixture({ maxRefreshHistory: 1 });
    const client = register(f.service);
    const token = issue(f.service, client);
    const next = refresh(f.service, client, token.refresh_token);
    expect(() => refresh(f.service, client, next.refresh_token)).toThrow("history_capacity");
    expect(await f.service.verifyAccessToken(next.access_token)).toBeDefined();
    expect(f.service.revokeTokenByOwner(next.refresh_token)).toBe(true);
  });

  it("enforces strict single-use in the same second and revokes the replayed family", async () => {
    const f = fixture({ refreshRotationGraceSeconds: 0 });
    const client = register(f.service);
    const token = issue(f.service, client);
    const sibling = issue(f.service, client);
    const next = refresh(f.service, client, token.refresh_token);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
    await expect(f.service.verifyAccessToken(next.access_token)).rejects.toThrow();
    expect(await f.service.verifyAccessToken(sibling.access_token)).toBeDefined();
  });

  it("revokes a superseded refresh token while it is still accepted for retry", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    const next = refresh(f.service, client, token.refresh_token);
    f.advance(1);
    f.service.revokeToken({ client_id: client, token: token.refresh_token });
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
    await expect(f.service.verifyAccessToken(next.access_token)).rejects.toThrow();
  });

  it("lets the owner revoke an everlasting retired token beyond the old history retention", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client, "gateway-only");
    const next = refresh(f.service, client, token.refresh_token);
    f.advance(3601);
    expect(f.service.revokeTokenByOwner(token.refresh_token)).toBe(true);
    expect(() => refresh(f.service, client, next.refresh_token)).toThrow();
  });

  it("returns the same rotation result after reopen without inserting more credentials", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client, "gateway-only");
    const next = refresh(f.service, client, token.refresh_token);
    f.store.close();
    f.advance(1);
    const reopened = f.open();
    const retried = refresh(reopened.service, client, token.refresh_token);
    expect(retried.refresh_token === next.refresh_token).toBe(true);
    expect(retried.access_token === next.access_token).toBe(true);
    expect(retried.expires_in).toBe(next.expires_in - 1);
    const db = new DatabaseSync(f.path, { readOnly: true });
    expect(db.prepare("SELECT count(*) AS n FROM tokens").get()?.n).toBe(3);
    db.close();
    for (const name of readdirSync(f.directory).filter((n) => n.startsWith("oauth-grants"))) {
      const bytes = readFileSync(join(f.directory, name));
      for (const value of [
        token.access_token,
        token.refresh_token,
        next.access_token,
        next.refresh_token
      ])
        expect(bytes.includes(Buffer.from(value))).toBe(false);
    }
  });

  it("rejects replay at the exact grace boundary and revokes every successor", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    const next = refresh(f.service, client, token.refresh_token);
    f.advance(59);
    expect(
      refresh(f.service, client, token.refresh_token).refresh_token === next.refresh_token
    ).toBe(true);
    f.advance(1);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
    expect(() => refresh(f.service, client, next.refresh_token)).toThrow();
    await expect(f.service.verifyAccessToken(next.access_token)).rejects.toThrow();
  });

  it("does not revoke a family on mismatched client or resource replay", async () => {
    const f = fixture();
    const client = register(f.service);
    const other = register(f.service);
    const token = issue(f.service, client);
    const next = refresh(f.service, client, token.refresh_token);
    f.advance(61);
    expect(() => refresh(f.service, other, token.refresh_token)).toThrow();
    expect(() =>
      f.service.exchangeRefreshToken({
        grant_type: "refresh_token",
        client_id: client,
        refresh_token: token.refresh_token,
        resource: "https://other.example/mcp"
      })
    ).toThrow();
    expect(await f.service.verifyAccessToken(next.access_token)).toBeDefined();
  });

  it("preserves the v3 rollback schema and removes retired refreshes from the live token table", () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    refresh(f.service, client, token.refresh_token);
    const db = new DatabaseSync(f.path, { readOnly: true });
    try {
      expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      expect(
        db
          .prepare("PRAGMA table_info(tokens)")
          .all()
          .map((row) => row.name)
      ).toEqual(["tokenHash", "kind", "grantId", "expiresAt"]);
      expect(db.prepare("SELECT count(*) AS n FROM tokens WHERE kind='refresh'").get()?.n).toBe(1);
    } finally {
      db.close();
    }
  });

  it("retains access, refresh, identity and profile across reopen without plaintext persistence", async () => {
    const f = fixture();
    const clientId = register(f.service);
    const token = issue(f.service, clientId);
    const identity = await f.service.authenticateConnection(token.access_token);
    expect(identity).toMatchObject({ clientId, surfaceProfile: "full", scopes: ["mcp:tools"] });
    expect(identity.connectionId).toBe(identity.grantId);
    f.service.restrictConnection(token.access_token, "gateway-only");
    for (const name of readdirSync(f.directory).filter((name) => name.startsWith("oauth-grants"))) {
      const bytes = readFileSync(join(f.directory, name));
      expect(bytes.includes(Buffer.from(token.access_token))).toBe(false);
      expect(bytes.includes(Buffer.from(token.refresh_token))).toBe(false);
      if (process.platform !== "win32")
        expect(statSync(join(f.directory, name)).mode & 0o077).toBe(0);
    }
    f.store.close();
    const reopened = f.open();
    expect(await reopened.service.verifyAccessToken(token.access_token)).toMatchObject({
      clientId
    });
    expect(await reopened.service.authenticateConnection(token.access_token)).toMatchObject({
      grantId: identity.grantId,
      surfaceProfile: "gateway-only"
    });
    const rotated = refresh(reopened.service, clientId, token.refresh_token);
    expect(await reopened.service.authenticateConnection(rotated.access_token)).toMatchObject({
      grantId: identity.grantId,
      surfaceProfile: "gateway-only"
    });
    f.advance(61); // Replay outside grace revokes the complete family.
    expect(() => refresh(reopened.service, clientId, token.refresh_token)).toThrow();
    await expect(reopened.service.verifyAccessToken(token.access_token)).rejects.toThrow();
  });

  it("isolates grants of one client, snapshots future defaults, and forbids self promotion", async () => {
    const f = fixture();
    const client = register(f.service);
    const first = issue(f.service, client);
    f.owner.setClientDefault(client, "gateway-only");
    const second = issue(f.service, client);
    const a = await f.service.authenticateConnection(first.access_token);
    const b = await f.service.authenticateConnection(second.access_token);
    expect(a.grantId).not.toBe(b.grantId);
    expect(a.surfaceProfile).toBe("full");
    expect(b.surfaceProfile).toBe("gateway-only");
    f.owner.setClientDefault(client, "full");
    expect((await f.service.authenticateConnection(second.access_token)).surfaceProfile).toBe(
      "gateway-only"
    );
    expect(() => f.service.restrictConnection(second.access_token, "full")).toThrow(
      "self_promotion"
    );
    f.service.restrictConnection(first.access_token, "gateway-only");
    f.owner.setGrantProfile(a.grantId, "full");
    expect((await f.service.authenticateConnection(first.access_token)).surfaceProfile).toBe(
      "full"
    );
    expect((await f.service.authenticateConnection(second.access_token)).surfaceProfile).toBe(
      "gateway-only"
    );
    expect(() => f.owner.setGrantProfile("unknown", "full")).toThrow();
    expect(() => f.owner.setGrantProfile(a.grantId, "invalid" as "full")).toThrow();
    expect(JSON.stringify(f.owner.listConnections())).not.toContain(first.access_token);
    expect(JSON.stringify(f.owner.listConnections())).not.toContain("tokenHash");
    expect(f.owner.listConnections()).toHaveLength(2);
  });

  it("rechecks profile from a second handle and only one refresh consumes a credential", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    const other = f.open();
    const identity = await f.service.authenticateConnection(token.access_token);
    other.owner.setGrantProfile(identity.grantId, "gateway-only");
    expect((await f.service.authenticateConnection(token.access_token)).surfaceProfile).toBe(
      "gateway-only"
    );
    const next = refresh(other.service, client, token.refresh_token);
    // The second handle retries the same committed rotation within grace.
    expect(refresh(f.service, client, token.refresh_token).access_token).toBeTruthy();
    expect(await f.service.authenticateConnection(next.access_token)).toMatchObject({
      grantId: identity.grantId
    });
    f.advance(61);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
    await expect(f.service.authenticateConnection(next.access_token)).rejects.toThrow();
  });

  it("accepts a just-superseded refresh token inside the rotation grace window", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client, "gateway-only");

    const first = refresh(f.service, client, token.refresh_token);
    // Both consumers receive the same committed rotation result.
    const second = refresh(f.service, client, token.refresh_token);
    expect(second.refresh_token === first.refresh_token).toBe(true);
    expect(second.access_token === first.access_token).toBe(true);
    expect(await f.service.authenticateConnection(first.access_token)).toMatchObject({
      clientId: client
    });
    expect(await f.service.authenticateConnection(second.access_token)).toMatchObject({
      clientId: client
    });

    f.advance(61);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
  });

  it("revokes a whole grant by token, respects client binding, and leaves sibling grants usable", async () => {
    const f = fixture();
    const client = register(f.service);
    const other = register(f.service);
    const a = issue(f.service, client);
    const b = issue(f.service, client);
    f.service.revokeToken({ client_id: other, token: a.access_token });
    expect(await f.service.verifyAccessToken(a.access_token)).toBeDefined();
    const next = refresh(f.service, client, a.refresh_token);
    f.service.revokeToken({
      client_id: client,
      token: a.access_token,
      token_type_hint: "refresh_token"
    });
    await expect(f.service.verifyAccessToken(next.access_token)).rejects.toThrow();
    expect(() => refresh(f.service, client, next.refresh_token)).toThrow();
    expect(await f.service.verifyAccessToken(b.access_token)).toBeDefined();
    f.store.close();
    const reopened = f.open();
    await expect(reopened.service.verifyAccessToken(a.access_token)).rejects.toThrow();
    expect(reopened.service.revokeTokenByOwner(b.refresh_token)).toBe(true);
    expect(reopened.owner.listConnections()).toHaveLength(0);
  });

  it("owner grant/client/all revocation survives reopen", async () => {
    const f = fixture();
    const client = register(f.service);
    const other = register(f.service);
    const a = issue(f.service, client);
    const b = issue(f.service, other);
    const aId = (await f.service.authenticateConnection(a.access_token)).grantId;
    expect(f.owner.revokeGrant(aId)).toBe(true);
    expect(f.service.revokeClientByOwner(other)).toBe(true);
    f.store.close();
    const reopened = f.open();
    await expect(reopened.service.verifyAccessToken(a.access_token)).rejects.toThrow();
    await expect(reopened.service.verifyAccessToken(b.access_token)).rejects.toThrow();
    const c = issue(reopened.service, client);
    expect(reopened.service.revokeAllByOwner()).toEqual({ clients: 1, grants: 1 });
    await expect(reopened.service.verifyAccessToken(c.access_token)).rejects.toThrow();
  });

  it("expires at exact boundaries and prunes expired tokens and orphaned grants", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    f.advance(900);
    await expect(f.service.verifyAccessToken(token.access_token)).rejects.toThrow();
    expect(f.owner.listConnections()).toHaveLength(1);
    f.advance(30 * 24 * 60 * 60 - 900);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow();
    expect(f.owner.listConnections()).toHaveLength(0);
    const db = new DatabaseSync(f.path);
    expect(db.prepare("SELECT count(*) AS n FROM tokens").get()?.n).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM grants").get()?.n).toBe(0);
    db.close();
  });

  it("bounds storage without revoking valid grants and rolls back failed refresh", async () => {
    const f = fixture({ maxTokens: 2 });
    const client = register(f.service);
    const token = issue(f.service, client);
    expect(() => refresh(f.service, client, token.refresh_token)).toThrow("capacity");
    expect(await f.service.verifyAccessToken(token.access_token)).toBeDefined();
    expect(() => issue(f.service, client)).toThrow("capacity");
    f.advance(900);
    expect(refresh(f.service, client, token.refresh_token).access_token).toBeTruthy();
    expect(f.owner.listConnections()).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32")(
    "rejects dangling database and sidecar symlinks without creating their targets",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "oauth-symlink-"));
      directories.push(directory);
      for (const suffix of ["", "-wal", "-shm"]) {
        const path = join(directory, "link-" + (suffix || "db") + ".sqlite3");
        const target = join(directory, "target-" + (suffix || "db"));
        symlinkSync(target, path + suffix);
        expect(() => createSqliteOAuthGrantStore(path)).toThrow("oauth_grant_store_invalid_path");
        expect(existsSync(target)).toBe(false);
      }
    }
  );

  it("persists future defaults and intersects a new grant request with the owner ceiling", () => {
    const f = fixture();
    const client = register(f.service);
    f.owner.setClientDefault(client, "gateway-only");
    f.store.close();
    const reopened = f.open();
    expect(reopened.owner.getClientDefault(client)).toBe("gateway-only");
    reopened.store.issue(
      {
        grantId: "request-full",
        clientId: client,
        resource: RESOURCE.href,
        scopes: ["mcp:tools"],
        requestedProfile: "full"
      },
      [
        { tokenHash: "a".repeat(64), kind: "access", expiresAt: 2000 },
        { tokenHash: "b".repeat(64), kind: "refresh", expiresAt: 3000 }
      ],
      1000
    );
    expect(reopened.owner.listConnections()[0]?.surfaceProfile).toBe("gateway-only");
    reopened.owner.setClientDefault(client, "full");
    reopened.store.issue(
      {
        grantId: "request-restricted",
        clientId: client,
        resource: RESOURCE.href,
        scopes: ["mcp:tools"],
        requestedProfile: "gateway-only"
      },
      [
        { tokenHash: "c".repeat(64), kind: "access", expiresAt: 2000 },
        { tokenHash: "d".repeat(64), kind: "refresh", expiresAt: 3000 }
      ],
      1000
    );
    expect(reopened.owner.listConnections().every((c) => c.surfaceProfile === "gateway-only")).toBe(
      true
    );
  });

  it("requires a valid access bearer for restriction and does not enrich SDK AuthInfo", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    expect(() => f.service.restrictConnection(token.refresh_token, "gateway-only")).toThrow();
    const sdk = await f.service.verifyAccessToken(token.access_token);
    expect(sdk).not.toHaveProperty("surfaceProfile");
    expect(sdk).not.toHaveProperty("grantId");
    f.advance(900);
    expect(() => f.service.restrictConnection(token.access_token, "gateway-only")).toThrow();
  });

  it("fails closed for corrupt or unsupported database schemas", () => {
    const directory = mkdtempSync(join(tmpdir(), "oauth-invalid-"));
    directories.push(directory);
    const path = join(directory, "bad.sqlite3");
    writeFileSync(path, "not a database", { mode: 0o600 });
    expect(() => createSqliteOAuthGrantStore(path)).toThrow("oauth_grant_store");
    rmSync(path);
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version=999");
    db.close();
    expect(() => createSqliteOAuthGrantStore(path)).toThrow("oauth_grant_store");
  });
});

describe("connection display labels", () => {
  let issuedCount = 0;
  function issued(store: ReturnType<typeof createSqliteOAuthGrantStore>, grantId: string) {
    issuedCount += 1;
    const hex = (suffix: "a" | "b"): string =>
      "a".repeat(61) + String(issuedCount).padStart(2, "0") + suffix;
    store.issue(
      { grantId, clientId: "client-1", resource: RESOURCE.href, scopes: ["mcp:tools"] },
      [
        { tokenHash: hex("a"), kind: "access", expiresAt: 9000 },
        { tokenHash: hex("b"), kind: "refresh", expiresAt: 9000 }
      ],
      1000
    );
  }
  it("auto-assigns Agent N names, renames durably, and validates bounds", () => {
    const f = fixture();
    issued(f.store, "g1");
    issued(f.store, "g2");
    expect(f.owner.listConnections().map((c) => c.label)).toEqual(["Agent 1", "Agent 2"]);
    f.owner.setConnectionLabel("g1", "  Web chat  ");
    expect(f.owner.listConnections()[0]?.label).toBe("Web chat");
    expect(() => f.owner.setConnectionLabel("g1", "   ")).toThrow("invalid_connection_label");
    expect(() => f.owner.setConnectionLabel("g1", "x".repeat(65))).toThrow(
      "invalid_connection_label"
    );
    expect(() => f.owner.setConnectionLabel("unknown", "Agent X")).toThrow("oauth_grant_not_found");
    expect(validateConnectionLabel(" Pi ")).toBe("Pi");
    f.store.close();
    const reopened = f.open();
    expect(reopened.owner.listConnections().map((c) => c.label)).toEqual(["Web chat", "Agent 2"]);
  });
  it.each([1, 2])(
    "migrates schema v%s without changing existing profiles or token expiry",
    (version) => {
      const directory = mkdtempSync(join(tmpdir(), "oauth-migrate-"));
      directories.push(directory);
      const path = join(directory, "oauth-grants.sqlite3");
      const legacy = new DatabaseSync(path);
      // Seed the legacy snapshot atomically instead of fsyncing every fixture statement.
      legacy.exec(`
      BEGIN;
      CREATE TABLE client_defaults (
        clientId TEXT PRIMARY KEY, surfaceProfile TEXT NOT NULL CHECK(surfaceProfile IN ('full','gateway-only'))
      ) STRICT;
      CREATE TABLE grants (
        grantId TEXT PRIMARY KEY, clientId TEXT NOT NULL, resource TEXT NOT NULL,
        scopes TEXT NOT NULL, surfaceProfile TEXT NOT NULL CHECK(surfaceProfile IN ('full','gateway-only')),
        createdAt INTEGER NOT NULL, lastSeenAt INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE tokens (
        tokenHash TEXT PRIMARY KEY CHECK(length(tokenHash)=64),
        kind TEXT NOT NULL CHECK(kind IN ('access','refresh')),
        grantId TEXT NOT NULL REFERENCES grants(grantId) ON DELETE CASCADE,
        expiresAt INTEGER NOT NULL
      ) STRICT;
      PRAGMA user_version=1;
    `);
      // Insert newest first to prove backfill follows createdAt, not row order.
      legacy
        .prepare("INSERT INTO grants VALUES(?,?,?,?,?,?,?)")
        .run("newer", "client-1", RESOURCE.href, `["mcp:tools"]`, "full", 200, 200);
      legacy
        .prepare("INSERT INTO grants VALUES(?,?,?,?,?,?,?)")
        .run("older", "client-1", RESOURCE.href, `["mcp:tools"]`, "gateway-only", 100, 100);
      legacy
        .prepare("INSERT INTO tokens VALUES(?,?,?,?)")
        .run("a".repeat(64), "access", "newer", 9000);
      legacy
        .prepare("INSERT INTO tokens VALUES(?,?,?,?)")
        .run("b".repeat(64), "refresh", "newer", 9000);
      legacy
        .prepare("INSERT INTO tokens VALUES(?,?,?,?)")
        .run("c".repeat(64), "access", "older", 9000);
      legacy
        .prepare("INSERT INTO tokens VALUES(?,?,?,?)")
        .run("d".repeat(64), "refresh", "older", 9000);
      if (version === 2) {
        legacy.exec(
          "ALTER TABLE grants ADD COLUMN label TEXT NOT NULL DEFAULT 'Retained'; PRAGMA user_version=2;"
        );
        legacy.prepare("UPDATE grants SET label=? WHERE grantId=?").run("Named grant", "older");
      }
      legacy.exec("COMMIT");
      legacy.close();
      const store = createSqliteOAuthGrantStore(path);
      stores.push(store);
      const owner = new OwnerConnectionService(store, () => 1000);
      expect(owner.listConnections().map((c) => [c.grantId, c.label, c.surfaceProfile])).toEqual([
        ["older", version === 1 ? "Agent 1" : "Named grant", "gateway-only"],
        ["newer", version === 1 ? "Agent 2" : "Retained", "full"]
      ]);
      expect(store.findToken("d".repeat(64), "refresh", 1000)).toMatchObject({
        surfaceProfile: "gateway-only",
        profileCeiling: "full",
        expiresAt: 9000
      });
      const migrated = new DatabaseSync(path, { readOnly: true });
      expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
      expect(migrated.prepare("SELECT count(*) AS n FROM tokens").get()?.n).toBe(4);
      migrated.close();
      owner.setGrantProfile("older", "full");
      expect(owner.listConnections()[0]?.surfaceProfile).toBe("full");
      owner.setConnectionLabel("older", "Legacy Pi");
      expect(owner.listConnections()[0]?.label).toBe("Legacy Pi");
    },
    // Real durable SQLite I/O and ACL subprocesses on hosted Windows are not a 5s latency gate.
    process.platform === "win32" ? 15_000 : 5_000
  );
});

describe("surface foundation", () => {
  it("resolves overrides, future defaults, and compatibility full without widening", () => {
    expect(resolveSurfaceProfile()).toBe("full");
    expect(resolveSurfaceProfile(undefined, "gateway-only")).toBe("gateway-only");
    expect(resolveSurfaceProfile("full", "gateway-only")).toBe("full");
    expect(() => resolveSurfaceProfile("unknown" as "full")).toThrow();
  });
  it("requires explicit provider classification and blocks hidden builtins", () => {
    for (const name of [
      "core.read",
      "core.exec",
      "context.bootstrap",
      "skills.read",
      "task.start",
      "media.read_image"
    ]) {
      expect(isToolVisibleForProfile("gateway-only", { name, source: "builtin" })).toBe(false);
      expect(isToolVisibleForProfile("full", { name, source: "builtin" })).toBe(true);
    }
    for (const name of [
      "core.ping",
      "debate.create",
      "debate.join",
      "debate.read",
      "debate.send",
      "debate.wait",
      "debate.stop"
    ]) {
      expect(isToolVisibleForProfile("gateway-only", { name, source: "builtin" })).toBe(true);
    }
    expect(isToolVisibleForProfile("gateway-only", { name: "kb.search", source: "provider" })).toBe(
      true
    );
    expect(
      isToolVisibleForProfile("gateway-only", { name: "unknown.tool", source: "builtin" })
    ).toBe(false);
    expect(
      isToolVisibleForProfile("gateway-only", { name: "debate.admin", source: "builtin" })
    ).toBe(false);
    expect(() =>
      isToolVisibleForProfile("bad" as "full", { name: "core.ping", source: "builtin" })
    ).toThrow();
  });
});

describe("gateway-only onboarding", () => {
  it("never grants Full, survives a year offline and reopen, rotates and remains revocable", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client, "gateway-only");
    const original = await f.service.authenticateConnection(token.access_token);
    expect(original.surfaceProfile).toBe("gateway-only");
    expect(f.owner.listConnections()[0]?.profileCeiling).toBe("gateway-only");
    expect(() => f.owner.setGrantProfile(original.grantId, "full")).toThrow("cannot_be_promoted");
    f.advance(365 * 24 * 60 * 60);
    await expect(f.service.verifyAccessToken(token.access_token)).rejects.toThrow();
    expect(f.owner.listConnections()).toHaveLength(1);
    expect(f.store.hasClient(client, 1000 + 365 * 24 * 60 * 60)).toBe(true);
    f.store.close();
    const reopened = f.open();
    const rotated = refresh(reopened.service, client, token.refresh_token);
    expect(await reopened.service.authenticateConnection(rotated.access_token)).toMatchObject({
      grantId: original.grantId,
      surfaceProfile: "gateway-only"
    });
    f.advance(61);
    const db = new DatabaseSync(f.path);
    expect(
      db.prepare("SELECT expiresAt FROM tokens WHERE kind='refresh'").get()?.expiresAt
    ).toBeNull();
    db.close();
    for (const name of readdirSync(f.directory).filter((n) => n.startsWith("oauth-grants"))) {
      const bytes = readFileSync(join(f.directory, name));
      expect(bytes.includes(Buffer.from(rotated.refresh_token))).toBe(false);
    }
    reopened.owner.revokeGrant(original.grantId);
    await expect(reopened.service.verifyAccessToken(rotated.access_token)).rejects.toThrow();
    expect(() => refresh(reopened.service, client, rotated.refresh_token)).toThrow();
  });

  it("cannot store an everlasting Full refresh or a non-expiring access token", () => {
    const f = fixture();
    const grant = {
      grantId: "bad",
      clientId: "client",
      resource: RESOURCE.href,
      scopes: ["mcp:tools"]
    };
    expect(() =>
      f.store.issue(
        grant,
        [
          { tokenHash: "a".repeat(64), kind: "access", expiresAt: 2000 },
          { tokenHash: "b".repeat(64), kind: "refresh", expiresAt: null }
        ],
        1000
      )
    ).toThrow("invalid_tokens");
    expect(() =>
      f.store.issue(
        { ...grant, profileCeiling: "gateway-only" },
        [
          { tokenHash: "a".repeat(64), kind: "access", expiresAt: null },
          { tokenHash: "b".repeat(64), kind: "refresh", expiresAt: null }
        ],
        1000
      )
    ).toThrow("invalid_tokens");
    expect(f.owner.listConnections()).toHaveLength(0);
  });

  it("retains requested gateway-only even if a consent caller attempts Full", async () => {
    const f = fixture();
    const client = register(f.service);
    const verifier = "g".repeat(43);
    const pending = f.service.beginAuthorization({
      response_type: "code",
      client_id: client,
      redirect_uri: REDIRECT,
      code_challenge: f.service.pkceChallenge(verifier),
      code_challenge_method: "S256",
      resource: RESOURCE.href,
      surface_profile: "gateway-only"
    });
    expect(f.service.authorizationDetails(pending.transactionId).requestedProfile).toBe(
      "gateway-only"
    );
    const callback = f.service.approveAuthorization(pending.transactionId, OWNER, "full");
    const token = f.service.exchangeAuthorizationCode({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code") ?? "",
      client_id: client,
      redirect_uri: REDIRECT,
      resource: RESOURCE.href,
      code_verifier: verifier
    });
    expect((await f.service.authenticateConnection(token.access_token)).surfaceProfile).toBe(
      "gateway-only"
    );
    expect(f.owner.listConnections()[0]?.profileCeiling).toBe("gateway-only");
  });
});

describe("per-connection result delivery", () => {
  it("defaults to structured and preserves independent delivery through refresh and reopen", async () => {
    const f = fixture();
    const client = register(f.service);
    const first = issue(f.service, client);
    const second = issue(f.service, client);
    const a = await f.service.authenticateConnection(first.access_token);
    expect(a.resultDelivery).toBe("structured");
    f.owner.setResultDelivery(a.grantId, "full-content");
    expect((await f.service.authenticateConnection(first.access_token)).resultDelivery).toBe(
      "full-content"
    );
    expect((await f.service.authenticateConnection(second.access_token)).resultDelivery).toBe(
      "structured"
    );
    f.service.restrictConnection(first.access_token, "gateway-only");
    expect((await f.service.authenticateConnection(first.access_token)).resultDelivery).toBe(
      "full-content"
    );
    f.store.close();
    const reopened = f.open();
    const rotated = refresh(reopened.service, client, first.refresh_token);
    expect(
      (await reopened.service.authenticateConnection(rotated.access_token)).resultDelivery
    ).toBe("full-content");
    reopened.owner.setResultDelivery(a.grantId, "structured");
    expect(
      (await reopened.service.authenticateConnection(rotated.access_token)).resultDelivery
    ).toBe("structured");
    expect(() => reopened.owner.setResultDelivery("missing", "full-content")).toThrow(
      "oauth_grant_not_found"
    );
    expect(() => reopened.owner.setResultDelivery(a.grantId, "invalid" as "structured")).toThrow(
      "invalid_result_delivery"
    );
    reopened.owner.revokeGrant(a.grantId);
    expect(() => reopened.owner.setResultDelivery(a.grantId, "full-content")).toThrow(
      "oauth_grant_not_found"
    );
  });

  it("adds presentation state to an existing v3 database without changing authority schema", async () => {
    const f = fixture();
    const client = register(f.service);
    const token = issue(f.service, client);
    f.store.close();
    const db = new DatabaseSync(f.path);
    db.exec("DROP TABLE grant_result_delivery");
    db.close();
    const reopened = f.open();
    expect((await reopened.service.authenticateConnection(token.access_token)).resultDelivery).toBe(
      "structured"
    );
    const inspect = new DatabaseSync(f.path);
    // The additive rotation table preserves the authority schema and v3 rollback.
    expect(inspect.prepare("PRAGMA user_version").get()?.user_version).toBe(3);
    inspect.close();
  });
});
