/** Owner-issued non-interactive bearer credentials; additive SQLite v3 companion store. */
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { closeSync, chmodSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_MAX_PERSISTED_AUDIT_ROWS } from "../observability/sqlite-audit.js";
import { ensureWindowsPrivateAcl } from "../shared/windows-private-acl.js";

import { validateToolNaming, type ToolNaming } from "../kernel/tool-identity.js";
const MAX_HOST_TOKENS = 64;
const LEGACY_IDLE_SECONDS = 15 * 24 * 60 * 60;
const DEFAULT_LAST_USED_DEBOUNCE_SECONDS = 60;
const MIN_AUDIT_PRUNE_BATCH_LIMIT = 1024;
const MAX_AUDIT_PRUNE_BATCH = 64;

export interface HostTokenMetadata {
  readonly toolNaming?: ToolNaming;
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
  readonly #lastUsedDebounceSeconds: number;
  readonly #auditPruneBatch: number;
  #closed = false;
  constructor(
    path: string,
    options: {
      maxAuditRows?: number;
      requireExisting?: boolean;
      lastUsedDebounceSeconds?: number;
    } = {}
  ) {
    this.#maxAuditRows = options.maxAuditRows ?? DEFAULT_MAX_PERSISTED_AUDIT_ROWS;
    if (!Number.isSafeInteger(this.#maxAuditRows) || this.#maxAuditRows < 1)
      throw new Error("invalid_host_token_audit_limit");
    this.#lastUsedDebounceSeconds =
      options.lastUsedDebounceSeconds ?? DEFAULT_LAST_USED_DEBOUNCE_SECONDS;
    if (!Number.isSafeInteger(this.#lastUsedDebounceSeconds) || this.#lastUsedDebounceSeconds < 0) {
      throw new Error("invalid_host_token_debounce");
    }
    this.#auditPruneBatch =
      this.#maxAuditRows >= MIN_AUDIT_PRUNE_BATCH_LIMIT
        ? Math.min(MAX_AUDIT_PRUNE_BATCH, Math.floor(this.#maxAuditRows / 16))
        : 1;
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
        if (
          !this.#db
            .prepare("PRAGMA table_info(permanent_host_tokens)")
            .all()
            .some((column) => column.name === "toolNaming")
        ) {
          this.#db.exec(
            "ALTER TABLE permanent_host_tokens ADD COLUMN toolNaming TEXT NOT NULL DEFAULT 'canonical'"
          );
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
    const inserted = this.#db
      .prepare("INSERT INTO host_token_audit(tokenId,event,actor,at) VALUES(?,?,?,?)")
      .run(tokenId, event, actor, now);
    const eventId = Number(inserted.lastInsertRowid);
    if (eventId <= this.#maxAuditRows) return;
    const anchor = this.#db.prepare("SELECT MIN(eventId) AS minId FROM host_token_audit").get() as {
      minId: number | null;
    };
    if (anchor.minId === null || eventId - anchor.minId + 1 <= this.#maxAuditRows) return;
    // Amortize the bounded-audit prune: keep the newest window and delete an occasional batch
    // with one O(1) primary-key range delete instead of an OFFSET scan on every authentication.
    const retainedRows = this.#maxAuditRows - (this.#auditPruneBatch - 1);
    this.#db.prepare("DELETE FROM host_token_audit WHERE eventId <= ?").run(eventId - retainedRows);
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

  setToolNaming(tokenId: string, profile: ToolNaming): void {
    if (
      !this.#db
        .prepare("UPDATE permanent_host_tokens SET toolNaming=? WHERE tokenId=?")
        .run(validateToolNaming(profile), tokenId).changes
    )
      throw new Error("host_token_not_found");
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
          "SELECT tokenHash,tokenId,label,createdAt,lastUsedAt,toolNaming FROM permanent_host_tokens WHERE tokenHash=?"
        )
        .get(tokenHash) as (HostTokenMetadata & { tokenHash: string }) | undefined;
      if (!row) return undefined;
      if (!timingSafeEqual(Buffer.from(row.tokenHash, "hex"), Buffer.from(tokenHash, "hex")))
        return undefined;
      // Wall-clock rollback must not move the last-use observation backwards.
      const lastUsedAt = Math.max(now, row.lastUsedAt ?? row.createdAt);
      const shouldPersistLastUsed =
        row.lastUsedAt === null ||
        (lastUsedAt > row.lastUsedAt &&
          lastUsedAt - row.lastUsedAt >= this.#lastUsedDebounceSeconds);
      if (shouldPersistLastUsed) {
        this.#db
          .prepare("UPDATE permanent_host_tokens SET lastUsedAt=? WHERE tokenHash=?")
          .run(lastUsedAt, tokenHash);
      }
      // Used events are never debounced: every successful authentication remains auditable.
      this.#audit(row.tokenId, "used", "host", now);
      return {
        tokenId: row.tokenId,
        label: row.label,
        createdAt: row.createdAt,
        lastUsedAt,
        ...(row.toolNaming === "canonical"
          ? {}
          : { toolNaming: validateToolNaming(row.toolNaming) })
      };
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
        "SELECT tokenId,label,createdAt,lastUsedAt,toolNaming FROM permanent_host_tokens ORDER BY createdAt,tokenId"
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
