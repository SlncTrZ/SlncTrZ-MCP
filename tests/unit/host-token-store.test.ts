import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { HostTokenStore } from "../../src/auth/host-token-store.js";

const YEARS_LATER = 10 * 365 * 24 * 60 * 60;

const roots: string[] = [];
const stores: HostTokenStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "slnctrz-host-store-"));
  roots.push(root);
  return { root, path: join(root, "hosts.sqlite3") };
}

describe("host token store", () => {
  it("issues hash-only credentials and authenticates without fixed expiry", () => {
    const store = new HostTokenStore(":memory:");
    const { token, metadata } = store.issue("Pi workstation", 100);
    expect(token).toMatch(/^hst_[A-Za-z0-9_-]{43}$/);
    expect(store.authenticate(token, 101)?.tokenId).toBe(metadata.tokenId);
    expect(store.authenticate(token, YEARS_LATER)).toBeDefined();
    expect(store.list()).toHaveLength(1);
    store.close();
  });

  it("migrates a legacy row without exposing it to old authentication or pruning", () => {
    const { path } = fixture();
    const token = "hst_" + "B".repeat(43);
    const hash = createHash("sha256").update(token).digest("hex");
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE host_tokens (tokenHash TEXT PRIMARY KEY, tokenId TEXT NOT NULL,
      label TEXT NOT NULL, createdAt INTEGER NOT NULL, lastUsedAt INTEGER)`);
    const now = Math.floor(Date.now() / 1000);
    const expired = "hst_" + "C".repeat(43);
    const seed = legacy.prepare("INSERT INTO host_tokens VALUES(?,?,?,?,?)");
    seed.run(hash, "legacy", "still active", now - 1, null);
    seed.run(
      createHash("sha256").update(expired).digest("hex"),
      "expired",
      "idle",
      now - 15 * 86_400,
      null
    );
    legacy.close();
    const store = new HostTokenStore(path);
    stores.push(store);
    const rollback = new DatabaseSync(path);
    try {
      rollback.exec(`CREATE TABLE IF NOT EXISTS host_tokens (tokenHash TEXT PRIMARY KEY)`);
      expect(
        rollback.prepare("SELECT tokenHash FROM host_tokens WHERE tokenHash=?").get(hash)
      ).toBeUndefined();
      expect(
        rollback
          .prepare("SELECT tokenId FROM host_tokens WHERE ? - COALESCE(lastUsedAt,createdAt) >= ?")
          .all(YEARS_LATER, 15 * 86_400)
      ).toEqual([]);
      expect(() =>
        rollback
          .prepare("INSERT INTO host_tokens VALUES(?,?,?,?,?)")
          .run(hash, "old", "old", 100, null)
      ).toThrow();
    } finally {
      rollback.close();
    }
    expect(store.authenticate(token, now + YEARS_LATER)?.tokenId).toBe("legacy");
    expect(store.authenticate(expired, now + YEARS_LATER)).toBeUndefined();
    expect(store.audit().map(({ event }) => event)).toEqual(["inactive_15d", "used"]);
  });

  it("owner revoke deletes credential but retains audit", () => {
    const store = new HostTokenStore(":memory:");
    const { token, metadata } = store.issue("OpenCode", 100);
    expect(store.revoke(metadata.tokenId, 110)).toBe(true);
    expect(store.revoke(metadata.tokenId, 111)).toBe(false);
    expect(store.authenticate(token, 120)).toBeUndefined();
    expect(store.audit().at(-1)?.event).toBe("revoked");
    store.close();
  });

  it("active clients survive years; invalid credentials do not move the anchor", () => {
    const store = new HostTokenStore(":memory:");
    stores.push(store);
    const issued = store.issue("long lived", 100);
    let at = 100;
    for (let i = 0; i < 100; i++) {
      at += YEARS_LATER;
      expect(store.authenticate(issued.token, at)).toBeDefined();
    }
    expect(store.authenticate(issued.token.slice(0, -1) + ".", at + 1)).toBeUndefined();
    expect(store.authenticate("hst_" + "A".repeat(43), at + 2)).toBeUndefined();
    expect(store.list()[0]?.lastUsedAt).toBe(at);
    expect(store.authenticate(issued.token, at + YEARS_LATER)).toBeDefined();
  });

  it("retains used and unused tokens after years of downtime until explicitly revoked", () => {
    const { path } = fixture();
    let store = new HostTokenStore(path);
    const active = store.issue("active", 100);
    const unused = store.issue("unused", 100);
    store.authenticate(active.token, 200);
    store.close();
    store = new HostTokenStore(path);
    expect(store.authenticate(unused.token, YEARS_LATER)).toBeDefined();
    expect(store.authenticate(active.token, YEARS_LATER)).toBeDefined();
    expect(store.revoke(active.metadata.tokenId, YEARS_LATER + 1)).toBe(true);
    store.close();
    store = new HostTokenStore(path);
    stores.push(store);
    expect(store.list().map((row) => row.tokenId)).toEqual([unused.metadata.tokenId]);
    expect(store.authenticate(active.token, YEARS_LATER + 2)).toBeUndefined();
    expect(store.audit().map((e) => e.event)).toEqual([
      "issued",
      "issued",
      "used",
      "used",
      "used",
      "revoked"
    ]);
  });

  it("stores only hashes and bounded separate audit; keeps the SQLite version unchanged", () => {
    const { path } = fixture();
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version=3");
    db.close();
    const store = new HostTokenStore(path, { maxAuditRows: 3 });
    const issued = store.issue("private", 100);
    for (let at = 101; at < 106; at++) store.authenticate(issued.token, at);
    expect(store.audit()).toHaveLength(3);
    expect(store.revoke(issued.metadata.tokenId, 106)).toBe(true);
    expect(store.audit().at(-1)?.event).toBe("revoked");
    store.close();
    const raw = new DatabaseSync(path);
    expect(raw.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 3 });
    expect(raw.prepare("SELECT count(*) n FROM permanent_host_tokens").get()).toMatchObject({
      n: 0
    });
    const columns = raw
      .prepare("PRAGMA table_info(host_token_audit)")
      .all()
      .map((r) => r.name);
    expect(columns).not.toContain("tokenHash");
    const audit = JSON.stringify(raw.prepare("SELECT * FROM host_token_audit").all());
    expect(audit).not.toContain(issued.token);
    expect(audit).not.toContain(createHash("sha256").update(issued.token).digest("hex"));
    raw.close();
    expect(readFileSync(path).includes(Buffer.from(issued.token))).toBe(false);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("serializes independent connections: revoke commits cannot be undone by auth", () => {
    const { path } = fixture();
    const a = new HostTokenStore(path),
      b = new HostTokenStore(path);
    stores.push(a, b);
    const first = a.issue("revoke", 100);
    expect(b.authenticate(first.token, 101)).toBeDefined();
    expect(a.revoke(first.metadata.tokenId, 102)).toBe(true);
    expect(b.authenticate(first.token, 103)).toBeUndefined();
    expect(b.authenticate(first.token, YEARS_LATER)).toBeUndefined();
  });

  it("does not regress lastUsedAt on clock rollback and rejects invalid timestamps", () => {
    const store = new HostTokenStore(":memory:");
    stores.push(store);
    const issued = store.issue("clock", 100);
    store.authenticate(issued.token, 200);
    expect(store.authenticate(issued.token, 150)?.lastUsedAt).toBe(200);
    expect(() => store.revoke(issued.metadata.tokenId, NaN)).toThrow("invalid_host_token_time");
    expect(() => store.authenticate(issued.token, -1)).toThrow("invalid_host_token_time");
  });

  it("debounces lastUsedAt persistence while auditing every use and preserving revoke", () => {
    const store = new HostTokenStore(":memory:");
    stores.push(store);
    const issued = store.issue("debounce", 1000);
    expect(store.authenticate(issued.token, 1001)?.lastUsedAt).toBe(1001);
    expect(store.list()[0]?.lastUsedAt).toBe(1001);
    expect(store.authenticate(issued.token, 1020)?.lastUsedAt).toBe(1020);
    expect(store.list()[0]?.lastUsedAt).toBe(1001);
    expect(store.authenticate(issued.token, 1061)?.lastUsedAt).toBe(1061);
    expect(store.list()[0]?.lastUsedAt).toBe(1061);
    expect(store.audit().filter(({ event }) => event === "used")).toHaveLength(3);
    expect(store.revoke(issued.metadata.tokenId, 1062)).toBe(true);
    expect(store.authenticate(issued.token, 1063)).toBeUndefined();
    expect(store.audit().at(-1)?.event).toBe("revoked");
    expect(() => new HostTokenStore(":memory:", { lastUsedDebounceSeconds: -1 })).toThrow(
      "invalid_host_token_debounce"
    );
  });

  it("amortizes bounded audit pruning without exceeding the configured row limit", () => {
    const maxAuditRows = 2048;
    const store = new HostTokenStore(":memory:", { maxAuditRows });
    stores.push(store);
    const issued = store.issue("bounded", 100);
    for (let index = 1; index <= maxAuditRows; index += 1) {
      expect(store.authenticate(issued.token, 100 + index)).toBeDefined();
    }
    // One issued event plus maxAuditRows uses triggers the first O(1) batch prune (64 rows).
    const prunedLength = maxAuditRows - 63;
    expect(store.audit()).toHaveLength(prunedLength);
    for (let index = 0; index < 10; index += 1) {
      store.authenticate(issued.token, 5000 + index);
    }
    expect(store.audit()).toHaveLength(prunedLength + 10);
    for (let index = 0; index < 53; index += 1) {
      store.authenticate(issued.token, 6000 + index);
    }
    expect(store.audit()).toHaveLength(maxAuditRows);
    store.authenticate(issued.token, 7000);
    expect(store.audit()).toHaveLength(prunedLength);
    expect(store.audit().length).toBeLessThanOrEqual(maxAuditRows);
    expect(store.revoke(issued.metadata.tokenId, 7001)).toBe(true);
    const audit = store.audit();
    expect(audit.length).toBeLessThanOrEqual(maxAuditRows);
    expect(audit.at(-1)).toMatchObject({ event: "revoked", at: 7001 });
  });

  it("rejects capacity without evicting active credentials", () => {
    const store = new HostTokenStore(":memory:");
    stores.push(store);
    for (let i = 0; i < 64; i++) store.issue("client", 100);
    expect(() => store.issue("overflow", 101)).toThrow("host_token_capacity");
    expect(store.list()).toHaveLength(64);
    expect(store.audit()).toHaveLength(64);
  });

  it.skipIf(process.platform === "win32")(
    "rejects DB, WAL and directory symlinks without touching targets",
    () => {
      const { root, path } = fixture();
      const target = join(root, "target");
      writeFileSync(target, "untouched");
      for (const suffix of ["", "-wal", "-shm"]) {
        symlinkSync(target, path + suffix);
        expect(() => new HostTokenStore(path)).toThrow("invalid_host_token_path");
        expect(readFileSync(target, "utf8")).toBe("untouched");
        rmSync(path + suffix);
      }
      const directory = join(root, "linked");
      symlinkSync(root, directory, "dir");
      expect(() => new HostTokenStore(join(directory, "new.sqlite3"))).toThrow(
        "invalid_host_token_path"
      );
    }
  );
});
