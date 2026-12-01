/** Owner-issued non-interactive bearer credentials; additive SQLite v3 companion store. */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { closeSync, chmodSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_MAX_PERSISTED_AUDIT_ROWS } from "../observability/sqlite-audit.js";
import { ensureWindowsPrivateAcl } from "../shared/windows-private-acl.js";

const MAX_HOST_TOKENS = 64;
const LEGACY_IDLE_SECONDS = 15 * 24 * 60 * 60;

export interface HostTokenMetadata {
  readonly tokenId: string;
  readonly label: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

export interface HostTokenIssue {
  readonly token: string;
  readonly metadata: HostTokenMetadata;
}

export class HostTokenStore {
  readonly #db: DatabaseSync;
  readonly #maxAuditRows: number;
  #closed = false;
  constructor(path: string, options: { maxAuditRows?: number; requireExisting?: boolean } = {}) {
    this.#maxAuditRows = options.maxAuditRows ?? DEFAULT_MAX_PERSISTED_AUDIT_ROWS;
    if (!Number.isSafeInteger(this.#maxAuditRows) || this.#maxAuditRows < 1)
      throw new Error("invalid_host_token_audit_limit");
    if (path !== ":memory:") {
      const directory = dirname(path);
      const directoryStat = lstatSync(directory, { throwIfNoEntry: false });
      if (directoryStat && (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()))
        throw new Error("invalid_host_token_path");
      if (options.requireExisting) {
        if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
          throw new Error("host_token_store_not_initialized");
        }
      } else {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        ensureWindowsPrivateAcl(directory, "directory");
        try {
          closeSync(openSync(path, "wx", 0o600));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
      for (const candidate of [path, path + "-wal", path + "-shm"]) {
        const stat = lstatSync(candidate, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("invalid_host_token_path");
        if (process.platform !== "win32") chmodSync(candidate, 0o600);
        ensureWindowsPrivateAcl(candidate, "file");
      }
    }
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
      this.#transaction(() => {
        const legacy = this.#db
          .prepare("SELECT type FROM sqlite_schema WHERE name='host_tokens'")
          .get()?.type;
        if (options.requireExisting && legacy !== "view") {
          throw new Error("host_token_store_not_initialized");
        }
        this.#db.exec(`CREATE TABLE IF NOT EXISTS permanent_host_tokens (
          tokenHash TEXT PRIMARY KEY CHECK(length(tokenHash)=64),
          tokenId TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
          createdAt INTEGER NOT NULL, lastUsedAt INTEGER
        ) STRICT;
        CREATE TABLE IF NOT EXISTS host_token_audit (
          eventId INTEGER PRIMARY KEY, tokenId TEXT NOT NULL, event TEXT NOT NULL,
          actor TEXT NOT NULL, at INTEGER NOT NULL
        ) STRICT;`);
        if (legacy === "table") {
          const now = Math.floor(Date.now() / 1000);
          const cutoff = now - LEGACY_IDLE_SECONDS;
          for (const row of this.#db
            .prepare("SELECT tokenId FROM host_tokens WHERE COALESCE(lastUsedAt, createdAt) <= ?")
            .all(cutoff)) {
            if (typeof row.tokenId === "string")
              this.#audit(row.tokenId, "inactive_15d", "system", now);
          }
          this.#db
            .prepare(
              `INSERT INTO permanent_host_tokens
            SELECT tokenHash, tokenId, label, createdAt, lastUsedAt FROM host_tokens
            WHERE COALESCE(lastUsedAt, createdAt) > ?`
            )
            .run(cutoff);
          this.#db.exec("DROP TABLE host_tokens");
        }
        // Older versions see no usable rows and cannot mutate the permanent credentials.
        this.#db.exec(`CREATE VIEW IF NOT EXISTS host_tokens AS
          SELECT NULL AS tokenHash, NULL AS tokenId, NULL AS label,
            NULL AS createdAt, NULL AS lastUsedAt WHERE 0;`);
      });
      if (path !== ":memory:") {
        for (const candidate of [path, path + "-wal", path + "-shm"]) {
          const stat = lstatSync(candidate, { throwIfNoEntry: false });
          if (!stat) continue;
          if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("invalid_host_token_path");
          if (process.platform !== "win32") chmodSync(candidate, 0o600);
          ensureWindowsPrivateAcl(candidate, "file");
        }
      }
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  #transaction<T>(action: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #audit(tokenId: string, event: string, actor: string, now: number): void {
    this.#db
      .prepare("INSERT INTO host_token_audit(tokenId,event,actor,at) VALUES(?,?,?,?)")
      .run(tokenId, event, actor, now);
    this.#db
      .prepare(
        `DELETE FROM host_token_audit WHERE eventId <= COALESCE(
      (SELECT eventId FROM host_token_audit ORDER BY eventId DESC LIMIT 1 OFFSET ?), 0
    )`
      )
      .run(this.#maxAuditRows);
  }

  issue(
    label: string,
    now: number = Math.floor(Date.now() / 1000),
    actor: "owner" | "local_cli" = "owner"
  ): HostTokenIssue {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("invalid_host_token_time");
    const clean = label.trim();
    if (clean.length < 1 || clean.length > 64) throw new Error("invalid_host_token_label");
    const token = "hst_" + randomBytes(32).toString("base64url");
    const tokenId = randomBytes(12).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    return this.#transaction(() => {
      const count = this.#db.prepare("SELECT count(*) AS n FROM permanent_host_tokens").get() as {
        n: number;
      };
      if (count.n >= MAX_HOST_TOKENS) throw new Error("host_token_capacity");
      this.#db
        .prepare(
          "INSERT INTO permanent_host_tokens(tokenHash,tokenId,label,createdAt,lastUsedAt) VALUES(?,?,?,?,NULL)"
        )
        .run(tokenHash, tokenId, clean, now);
      this.#audit(tokenId, "issued", actor, now);
      return { token, metadata: { tokenId, label: clean, createdAt: now, lastUsedAt: null } };
    });
  }

  authenticate(
    token: string,
    now: number = Math.floor(Date.now() / 1000)
  ): HostTokenMetadata | undefined {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("invalid_host_token_time");
    if (!/^hst_[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    return this.#transaction(() => {
      const row = this.#db
        .prepare(
          "SELECT tokenHash,tokenId,label,createdAt,lastUsedAt FROM permanent_host_tokens WHERE tokenHash=?"
        )
        .get(tokenHash) as (HostTokenMetadata & { tokenHash: string }) | undefined;
      if (!row) return undefined;
      if (!timingSafeEqual(Buffer.from(row.tokenHash, "hex"), Buffer.from(tokenHash, "hex")))
        return undefined;
      // Wall-clock rollback must not move the last-use observation backwards.
      const lastUsedAt = Math.max(now, row.lastUsedAt ?? row.createdAt);
      this.#db
        .prepare("UPDATE permanent_host_tokens SET lastUsedAt=? WHERE tokenHash=?")
        .run(lastUsedAt, tokenHash);
      this.#audit(row.tokenId, "used", "host", now);
      return { tokenId: row.tokenId, label: row.label, createdAt: row.createdAt, lastUsedAt };
    });
  }

  revoke(tokenId: string, now: number = Math.floor(Date.now() / 1000)): boolean {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("invalid_host_token_time");
    return this.#transaction(() => {
      const removed = this.#db
        .prepare("DELETE FROM permanent_host_tokens WHERE tokenId=?")
        .run(tokenId);
      if (!removed.changes) return false;
      this.#audit(tokenId, "revoked", "owner", now);
      return true;
    });
  }

  list(): HostTokenMetadata[] {
    // SAFETY: The projection matches the types and nullability of the STRICT table columns.
    return this.#db
      .prepare(
        "SELECT tokenId,label,createdAt,lastUsedAt FROM permanent_host_tokens ORDER BY createdAt,tokenId"
      )
      .all() as unknown as HostTokenMetadata[];
  }

  audit(): { tokenId: string; event: string; actor: string; at: number }[] {
    return this.#db
      .prepare("SELECT tokenId,event,actor,at FROM host_token_audit ORDER BY eventId")
      .all() as { tokenId: string; event: string; actor: string; at: number }[];
  }

  close(): void {
    if (this.#closed) return;
    this.#db.close();
    this.#closed = true;
  }
}
