import { setTimeout as delay } from "node:timers/promises";
import { closeSync, lstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ensureWindowsPrivateAcl } from "../shared/windows-private-acl.js";

export const SAC_MAX_WAIT_MS = 20_000;
export const SAC_MAX_PAGE = 25;
export const SAC_MAX_CONTENT = 4096;
export const SAC_AGENT_CAPACITY = 512;
export const SAC_AGENT_ID = /^[a-z][a-z0-9_-]{1,47}$/u;
export const SAC_CLIENT_MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const MAX_MESSAGES = 20_000;
const MAX_PENDING_PER_INBOX = 1000;
const MAX_POLLS = 128;
const ACK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 250;
const SCHEMA_VERSION = 2;

type Box = "inbox" | "outbox";

export interface Agent {
  agentId: string;
  displayName: string;
}

interface AgentRow extends Agent {
  agentKey: number;
  connectionId: string;
  registeredAt: number;
  retiredAt: number | null;
}

interface LegacyAgent {
  agentId: string;
  connectionId: string;
  displayName: string;
}

interface Message {
  sequence: number;
  fromAgentId: string;
  toAgentId: string;
  clientMessageId: string;
  content: string;
  sentAt: number;
  acknowledgedAt: number | null;
}

export interface SacOwnerAgent {
  agentId: string;
  displayName: string;
  status: "active" | "retired";
  connectionId: string;
  connectionKind: "host" | "oauth";
  registeredAt: number;
  retiredAt: number | null;
  mailbox: {
    sent: number;
    received: number;
    pendingInbox: number;
    acknowledgedInbox: number;
  };
  activity: {
    lastSentAt: number | null;
    lastReceivedAt: number | null;
    lastAcknowledgedAt: number | null;
    lastActivityAt: number;
  };
}

export interface SacOwnerActivityEvent {
  type: "agent.registered" | "agent.retired" | "message.sent" | "message.acknowledged";
  at: number;
  agentId: string | null;
  fromAgentId: string | null;
  toAgentId: string | null;
  sequence: number | null;
}

export interface SacOwnerOverview {
  summary: {
    agents: {
      active: number;
      retired: number;
      capacity: number;
      remaining: number;
    };
    messages: {
      total: number;
      acknowledged: number;
      pending: number;
      pendingActive: number;
      pendingRetired: number;
      lastSentAt: number | null;
      lastAcknowledgedAt: number | null;
    };
  };
  agents: SacOwnerAgent[];
  activity: SacOwnerActivityEvent[];
}

export interface SacRetiredAgent {
  agentId: string;
  displayName: string;
  connectionId: string;
  connectionKind: "host" | "oauth";
  registeredAt: number;
  retiredAt: number;
  status: "retired";
}

export interface SacOwnerOverviewOptions {
  readonly activityLimit?: number;
  readonly agentLimit?: number;
  readonly includeRetired?: boolean;
}

export class SacError extends Error {}

function numberOrZero(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function connectionKind(connectionId: string): "host" | "oauth" {
  return connectionId.startsWith("host:") ? "host" : "oauth";
}

function ownerAgentFromRow(row: Record<string, unknown>): SacOwnerAgent {
  const connectionId = String(row.connectionId);
  const registeredAt = Number(row.registeredAt);
  const retiredAt = nullableNumber(row.retiredAt);
  const lastSentAt = nullableNumber(row.lastSentAt);
  const lastReceivedAt = nullableNumber(row.lastReceivedAt);
  const lastAcknowledgedAt = nullableNumber(row.lastAcknowledgedAt);
  const lastActivityAt = Math.max(
    registeredAt,
    retiredAt ?? 0,
    lastSentAt ?? 0,
    lastReceivedAt ?? 0,
    lastAcknowledgedAt ?? 0
  );
  return {
    agentId: String(row.agentId),
    displayName: String(row.displayName),
    status: retiredAt === null ? "active" : "retired",
    connectionId,
    connectionKind: connectionKind(connectionId),
    registeredAt,
    retiredAt,
    mailbox: {
      sent: numberOrZero(row.sent),
      received: numberOrZero(row.received),
      pendingInbox: numberOrZero(row.pendingInbox),
      acknowledgedInbox: numberOrZero(row.acknowledgedInbox)
    },
    activity: {
      lastSentAt,
      lastReceivedAt,
      lastAcknowledgedAt,
      lastActivityAt
    }
  };
}

export class SacStore {
  readonly #db: DatabaseSync;
  readonly #pollers = new Set<number>();
  readonly #stop = new AbortController();

  constructor(path: string) {
    if (path !== ":memory:") {
      try {
        closeSync(openSync(path, "wx", 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      for (const file of [path, `${path}-wal`, `${path}-shm`]) {
        const info = lstatSync(file, { throwIfNoEntry: false });
        if (info === undefined) continue;
        if (!info.isFile() || info.isSymbolicLink()) throw new Error("invalid_sac_database_path");
        ensureWindowsPrivateAcl(file, "file");
      }
    }
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec("PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
      this.#db.exec("PRAGMA foreign_keys=OFF;");
      this.#transaction(() => this.#migrateSchema());
      this.#db.exec("PRAGMA foreign_keys=ON;");
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  #createSchema(): void {
    this.#db.exec(`CREATE TABLE IF NOT EXISTS agents (
        agentKey INTEGER PRIMARY KEY AUTOINCREMENT,
        agentId TEXT NOT NULL,
        connectionId TEXT NOT NULL,
        displayName TEXT NOT NULL,
        registeredAt INTEGER NOT NULL,
        retiredAt INTEGER
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS sac_active_agent_id ON agents(agentId)
        WHERE retiredAt IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS sac_active_connection ON agents(connectionId)
        WHERE retiredAt IS NULL;
      CREATE TABLE IF NOT EXISTS messages (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        fromAgentKey INTEGER NOT NULL REFERENCES agents(agentKey),
        toAgentKey INTEGER NOT NULL REFERENCES agents(agentKey),
        clientMessageId TEXT NOT NULL,
        content TEXT NOT NULL,
        sentAt INTEGER NOT NULL,
        acknowledgedAt INTEGER,
        UNIQUE(fromAgentKey, clientMessageId)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sac_inbox ON messages(toAgentKey, sequence)
        WHERE acknowledgedAt IS NULL;
      CREATE INDEX IF NOT EXISTS sac_inbox_all ON messages(toAgentKey, sequence);
      CREATE INDEX IF NOT EXISTS sac_outbox ON messages(fromAgentKey, sequence);
      CREATE INDEX IF NOT EXISTS sac_ack_retention ON messages(acknowledgedAt)
        WHERE acknowledgedAt IS NOT NULL;`);
  }

  #tableColumns(table: "agents" | "messages"): Set<string> {
    // SAFETY: table is a fixed internal identifier, never caller input.
    const rows = this.#db.prepare(`PRAGMA table_info(${table})`).all() as unknown as {
      name: string;
    }[];
    return new Set(rows.map((row) => row.name));
  }

  #tableExists(table: "agents" | "messages"): boolean {
    return (
      this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !==
      undefined
    );
  }

  #migrateSchema(): void {
    if (Number(this.#db.prepare("PRAGMA user_version").get()?.user_version) > SCHEMA_VERSION) {
      throw new Error("unsupported_sac_schema");
    }
    const hasAgents = this.#tableExists("agents");
    const hasMessages = this.#tableExists("messages");
    if (!hasAgents && !hasMessages) {
      this.#createSchema();
      this.#db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      return;
    }
    const agentsColumns = this.#tableColumns("agents");
    const messagesColumns = this.#tableColumns("messages");
    const legacy =
      agentsColumns.has("agentId") &&
      !agentsColumns.has("agentKey") &&
      messagesColumns.has("fromAgentId") &&
      !messagesColumns.has("fromAgentKey");
    const current = agentsColumns.has("agentKey") && messagesColumns.has("fromAgentKey");
    if (current) {
      this.#createSchema();
      this.#db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      return;
    }
    if (!legacy) throw new Error("invalid_sac_schema");
    const legacyAgents = this.#db
      .prepare("SELECT agentId, connectionId, displayName FROM agents ORDER BY agentId")
      .all() as unknown as LegacyAgent[];
    const legacyMessages = numberOrZero(
      this.#db.prepare("SELECT count(*) AS n FROM messages").get()?.n
    );
    this.#db.exec("ALTER TABLE messages RENAME TO sac_legacy_messages");
    this.#db.exec("ALTER TABLE agents RENAME TO sac_legacy_agents");
    // Legacy indexes keep their names after the table rename; remove them so the
    // v2 index definitions are actually created for the new messages table.
    this.#db.exec(`DROP INDEX IF EXISTS sac_inbox;
      DROP INDEX IF EXISTS sac_outbox;
      DROP INDEX IF EXISTS sac_ack_retention;`);
    this.#createSchema();
    const migratedAt = Date.now();
    const insertAgent = this.#db.prepare(
      `INSERT INTO agents(agentId, connectionId, displayName, registeredAt, retiredAt)
       SELECT a.agentId, a.connectionId, a.displayName,
         COALESCE(
           (SELECT MIN(m.sentAt) FROM sac_legacy_messages m
            WHERE m.fromAgentId=a.agentId OR m.toAgentId=a.agentId),
           ?
         ),
         NULL
       FROM sac_legacy_agents a ORDER BY a.agentId`
    );
    insertAgent.run(migratedAt);
    this.#db.exec(`INSERT INTO messages(
        sequence, fromAgentKey, toAgentKey, clientMessageId, content, sentAt, acknowledgedAt)
      SELECT m.sequence,
        (SELECT a.agentKey FROM agents a WHERE a.agentId=m.fromAgentId AND a.retiredAt IS NULL),
        (SELECT a.agentKey FROM agents a WHERE a.agentId=m.toAgentId AND a.retiredAt IS NULL),
        m.clientMessageId, m.content, m.sentAt, m.acknowledgedAt
      FROM sac_legacy_messages m ORDER BY m.sequence`);
    const migratedMessages = numberOrZero(
      this.#db.prepare("SELECT count(*) AS n FROM messages").get()?.n
    );
    if (migratedAgents(legacyAgents, this.#db) || migratedMessages !== legacyMessages) {
      throw new Error("invalid_sac_migration");
    }
    // Preserve cursors even if retention removed the highest legacy sequence.
    this.#db.exec(`INSERT INTO sqlite_sequence(name,seq)
      SELECT 'messages',0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='messages');
      UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='sac_legacy_messages'),0)) WHERE name='messages'`);
    this.#db.exec("DROP TABLE sac_legacy_messages");
    this.#db.exec("DROP TABLE sac_legacy_agents");
    // Renaming tables retains index names until DROP; recreate those skipped by IF NOT EXISTS.
    this.#createSchema();
    this.#db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  #transaction<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #lookup(connectionId: string): AgentRow | undefined {
    return this.#db
      .prepare(
        `SELECT agentKey, agentId, displayName, connectionId, registeredAt, retiredAt
         FROM agents WHERE connectionId=? AND retiredAt IS NULL`
      )
      .get(connectionId) as AgentRow | undefined;
  }

  #lookupActiveById(agentId: string): AgentRow | undefined {
    return this.#db
      .prepare(
        `SELECT agentKey, agentId, displayName, connectionId, registeredAt, retiredAt
         FROM agents WHERE agentId=? AND retiredAt IS NULL`
      )
      .get(agentId) as AgentRow | undefined;
  }

  #actor(connectionId: string): AgentRow {
    const agent = this.#lookup(connectionId);
    if (agent === undefined) throw new SacError("sac_registration_required");
    return agent;
  }

  register(connectionId: string, agentId: string, displayName: string): Agent {
    return this.#transaction(() => {
      const existing = this.#lookup(connectionId);
      if (existing?.agentId === agentId) {
        return { agentId: existing.agentId, displayName: existing.displayName };
      }
      if (existing !== undefined) throw new SacError("sac_connection_already_registered");
      if (this.#lookupActiveById(agentId) !== undefined) {
        throw new SacError("sac_agent_id_unavailable");
      }
      const active = numberOrZero(
        this.#db.prepare("SELECT count(*) AS n FROM agents WHERE retiredAt IS NULL").get()?.n
      );
      if (active >= SAC_AGENT_CAPACITY) {
        throw new SacError("sac_agent_capacity");
      }
      this.#db
        .prepare(
          `INSERT INTO agents(agentId, connectionId, displayName, registeredAt, retiredAt)
           VALUES (?, ?, ?, ?, NULL)`
        )
        .run(agentId, connectionId, displayName, Date.now());
      return { agentId, displayName };
    });
  }

  listAgents(afterAgentId: string, limit: number): Agent[] {
    // SAFETY: Both projected columns are non-null TEXT in the STRICT agents table.
    return this.#db
      .prepare(
        `SELECT agentId, displayName FROM agents
         WHERE retiredAt IS NULL AND agentId>? ORDER BY agentId LIMIT ?`
      )
      .all(afterAgentId, limit) as unknown as Agent[];
  }

  send(connectionId: string, to: string, clientMessageId: string, content: string) {
    return this.#transaction(() => {
      const from = this.#actor(connectionId);
      const now = Date.now();
      const previous = this.#db
        .prepare(
          `SELECT m.sequence, m.content, t.agentId AS toAgentId
           FROM messages m JOIN agents t ON t.agentKey=m.toAgentKey
           WHERE m.fromAgentKey=? AND m.clientMessageId=?`
        )
        .get(from.agentKey, clientMessageId) as
        { sequence: number; content: string; toAgentId: string } | undefined;
      if (previous !== undefined) {
        if (previous.toAgentId !== to || previous.content !== content) {
          throw new SacError("sac_message_id_conflict");
        }
        return { sequence: previous.sequence, duplicate: true };
      }
      const target = this.#lookupActiveById(to);
      if (target === undefined) {
        throw new SacError("sac_recipient_not_found");
      }
      this.#db
        .prepare("DELETE FROM messages WHERE acknowledgedAt <= ?")
        .run(now - ACK_RETENTION_MS);
      if (Number(this.#db.prepare("SELECT count(*) AS n FROM messages").get()?.n) >= MAX_MESSAGES) {
        throw new SacError("sac_message_capacity");
      }
      const pending = this.#db
        .prepare("SELECT count(*) AS n FROM messages WHERE toAgentKey=? AND acknowledgedAt IS NULL")
        .get(target.agentKey);
      if (Number(pending?.n) >= MAX_PENDING_PER_INBOX) throw new SacError("sac_inbox_capacity");
      const indexed = this.#db
        .prepare(
          `INSERT INTO messages
        (fromAgentKey,toAgentKey,clientMessageId,content,sentAt) VALUES(?,?,?,?,?)`
        )
        .run(from.agentKey, target.agentKey, clientMessageId, content, now);
      return { sequence: Number(indexed.lastInsertRowid), duplicate: false };
    });
  }

  #read(agentKey: number, box: Box, after: number, limit: number) {
    const statement =
      box === "inbox"
        ? this.#db.prepare(
            `SELECT m.sequence, f.agentId AS fromAgentId, t.agentId AS toAgentId,
                    m.clientMessageId, m.content, m.sentAt, m.acknowledgedAt
             FROM messages m
             JOIN agents f ON f.agentKey=m.fromAgentKey
             JOIN agents t ON t.agentKey=m.toAgentKey
             WHERE m.toAgentKey=? AND m.acknowledgedAt IS NULL AND m.sequence>?
             ORDER BY m.sequence LIMIT ?`
          )
        : this.#db.prepare(
            `SELECT m.sequence, f.agentId AS fromAgentId, t.agentId AS toAgentId,
                    m.clientMessageId, m.content, m.sentAt, m.acknowledgedAt
             FROM messages m
             JOIN agents f ON f.agentKey=m.fromAgentKey
             JOIN agents t ON t.agentKey=m.toAgentKey
             WHERE m.fromAgentKey=? AND m.sequence>?
             ORDER BY m.sequence LIMIT ?`
          );
    // SAFETY: Each fixed query selects exactly the public Message columns.
    const messages = statement.all(agentKey, after, limit) as unknown as Message[];
    return { messages, nextSequence: messages.at(-1)?.sequence ?? after };
  }

  async read(
    connectionId: string,
    box: Box,
    after: number,
    limit: number,
    waitMs: number,
    signal?: AbortSignal
  ) {
    const actor = this.#actor(connectionId);
    const abort = AbortSignal.any([this.#stop.signal, ...(signal === undefined ? [] : [signal])]);
    abort.throwIfAborted();
    const initial = this.#read(actor.agentKey, box, after, limit);
    if (box === "outbox" || waitMs === 0 || initial.messages.length > 0) return initial;
    if (this.#pollers.size >= MAX_POLLS || this.#pollers.has(actor.agentKey)) {
      throw new SacError("sac_poll_capacity");
    }
    this.#pollers.add(actor.agentKey);
    try {
      const deadline = performance.now() + waitMs;
      let remaining = waitMs;
      while (remaining > 0) {
        await delay(Math.min(POLL_INTERVAL_MS, remaining), undefined, { signal: abort });
        abort.throwIfAborted();
        const active = this.#db
          .prepare(`SELECT 1 FROM agents WHERE agentKey=? AND connectionId=? AND retiredAt IS NULL`)
          .get(actor.agentKey, connectionId);
        if (active === undefined) throw new SacError("sac_registration_required");
        const result = this.#read(actor.agentKey, box, after, limit);
        if (result.messages.length > 0) return result;
        remaining = deadline - performance.now();
      }
      return initial;
    } finally {
      this.#pollers.delete(actor.agentKey);
    }
  }

  ack(connectionId: string, sequence: number): { acknowledged: true } {
    const to = this.#actor(connectionId);
    const change = this.#db
      .prepare(
        `UPDATE messages SET acknowledgedAt=COALESCE(acknowledgedAt, ?)
      WHERE sequence=? AND toAgentKey=?`
      )
      .run(Date.now(), sequence, to.agentKey);
    if (!change.changes) throw new SacError("sac_message_not_found");
    return { acknowledged: true };
  }

  retireAgent(agentId: string, retiredAt = Date.now()): SacRetiredAgent {
    return this.#transaction(() => {
      const active = this.#lookupActiveById(agentId);
      if (active === undefined) {
        const historical = this.#db
          .prepare("SELECT 1 FROM agents WHERE agentId=? LIMIT 1")
          .get(agentId);
        throw new SacError(
          historical === undefined ? "sac_agent_not_found" : "sac_agent_already_retired"
        );
      }
      const timestamp = Math.max(Math.trunc(retiredAt), active.registeredAt);
      const change = this.#db
        .prepare("UPDATE agents SET retiredAt=? WHERE agentKey=? AND retiredAt IS NULL")
        .run(timestamp, active.agentKey);
      if (!change.changes) throw new SacError("sac_agent_already_retired");
      return {
        agentId: active.agentId,
        displayName: active.displayName,
        connectionId: active.connectionId,
        connectionKind: connectionKind(active.connectionId),
        registeredAt: active.registeredAt,
        retiredAt: timestamp,
        status: "retired"
      };
    });
  }

  ownerAgents(options: Pick<SacOwnerOverviewOptions, "agentLimit" | "includeRetired"> = {}) {
    const limit = Math.min(Math.max(Math.trunc(options.agentLimit ?? 512), 1), 512);
    const includeRetired = options.includeRetired ?? true;
    const rows = this.#db
      .prepare(
        `SELECT a.agentKey, a.agentId, a.displayName, a.connectionId, a.registeredAt, a.retiredAt,
          (SELECT count(*) FROM messages m WHERE m.fromAgentKey=a.agentKey) AS sent,
          (SELECT count(*) FROM messages m WHERE m.toAgentKey=a.agentKey) AS received,
          (SELECT count(*) FROM messages m
            WHERE m.toAgentKey=a.agentKey AND m.acknowledgedAt IS NULL) AS pendingInbox,
          (SELECT count(*) FROM messages m
            WHERE m.toAgentKey=a.agentKey AND m.acknowledgedAt IS NOT NULL) AS acknowledgedInbox,
          (SELECT MAX(m.sentAt) FROM messages m WHERE m.fromAgentKey=a.agentKey) AS lastSentAt,
          (SELECT MAX(m.sentAt) FROM messages m WHERE m.toAgentKey=a.agentKey) AS lastReceivedAt,
          (SELECT MAX(m.acknowledgedAt) FROM messages m
            WHERE m.toAgentKey=a.agentKey) AS lastAcknowledgedAt
         FROM agents a
         WHERE (? = 1 OR a.retiredAt IS NULL)
         ORDER BY (a.retiredAt IS NOT NULL), a.agentId
         LIMIT ?`
      )
      .all(includeRetired ? 1 : 0, limit) as unknown as Record<string, unknown>[];
    return rows.map(ownerAgentFromRow);
  }

  ownerActivity(limit = 50): SacOwnerActivityEvent[] {
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const rows = this.#db
      .prepare(
        `SELECT type, at, agentId, fromAgentId, toAgentId, sequence FROM (
           SELECT 'agent.registered' AS type, a.registeredAt AS at, a.agentId AS agentId,
             NULL AS fromAgentId, NULL AS toAgentId, NULL AS sequence
           FROM agents a
           UNION ALL
           SELECT 'agent.retired', a.retiredAt, a.agentId, NULL, NULL, NULL
           FROM agents a WHERE a.retiredAt IS NOT NULL
           UNION ALL
           SELECT 'message.sent', m.sentAt, NULL, f.agentId, t.agentId, m.sequence
           FROM messages m
           JOIN agents f ON f.agentKey=m.fromAgentKey
           JOIN agents t ON t.agentKey=m.toAgentKey
           UNION ALL
           SELECT 'message.acknowledged', m.acknowledgedAt, t.agentId, f.agentId, t.agentId, m.sequence
           FROM messages m
           JOIN agents f ON f.agentKey=m.fromAgentKey
           JOIN agents t ON t.agentKey=m.toAgentKey
           WHERE m.acknowledgedAt IS NOT NULL
         )
         ORDER BY at DESC, sequence DESC
         LIMIT ?`
      )
      .all(bounded) as unknown as Record<string, unknown>[];
    return rows.map((row) => ({
      type: row.type as SacOwnerActivityEvent["type"],
      at: Number(row.at),
      agentId: row.agentId === null ? null : String(row.agentId),
      fromAgentId: row.fromAgentId === null ? null : String(row.fromAgentId),
      toAgentId: row.toAgentId === null ? null : String(row.toAgentId),
      sequence: row.sequence === null ? null : Number(row.sequence)
    }));
  }

  ownerOverview(options: SacOwnerOverviewOptions = {}): SacOwnerOverview {
    const activityLimit = Math.min(Math.max(Math.trunc(options.activityLimit ?? 50), 1), 100);
    const agentLimit = Math.min(Math.max(Math.trunc(options.agentLimit ?? 512), 1), 512);
    const includeRetired = options.includeRetired ?? true;
    const agentsSummary = this.#db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN retiredAt IS NULL THEN 1 ELSE 0 END), 0) AS active,
          COALESCE(SUM(CASE WHEN retiredAt IS NOT NULL THEN 1 ELSE 0 END), 0) AS retired
         FROM agents`
      )
      .get() as { active?: number; retired?: number };
    const active = numberOrZero(agentsSummary.active);
    const retired = numberOrZero(agentsSummary.retired);
    const messagesSummary = this.#db
      .prepare(
        `SELECT
          count(*) AS total,
          COALESCE(SUM(CASE WHEN m.acknowledgedAt IS NOT NULL THEN 1 ELSE 0 END), 0) AS acknowledged,
          COALESCE(SUM(CASE WHEN m.acknowledgedAt IS NULL THEN 1 ELSE 0 END), 0) AS pending,
          COALESCE(SUM(CASE WHEN m.acknowledgedAt IS NULL AND t.retiredAt IS NULL THEN 1 ELSE 0 END), 0) AS pendingActive,
          COALESCE(SUM(CASE WHEN m.acknowledgedAt IS NULL AND t.retiredAt IS NOT NULL THEN 1 ELSE 0 END), 0) AS pendingRetired,
          MAX(m.sentAt) AS lastSentAt,
          MAX(m.acknowledgedAt) AS lastAcknowledgedAt
         FROM messages m JOIN agents t ON t.agentKey=m.toAgentKey`
      )
      .get() as Record<string, unknown>;
    return {
      summary: {
        agents: {
          active,
          retired,
          capacity: SAC_AGENT_CAPACITY,
          remaining: Math.max(0, SAC_AGENT_CAPACITY - active)
        },
        messages: {
          total: numberOrZero(messagesSummary.total),
          acknowledged: numberOrZero(messagesSummary.acknowledged),
          pending: numberOrZero(messagesSummary.pending),
          pendingActive: numberOrZero(messagesSummary.pendingActive),
          pendingRetired: numberOrZero(messagesSummary.pendingRetired),
          lastSentAt: nullableNumber(messagesSummary.lastSentAt),
          lastAcknowledgedAt: nullableNumber(messagesSummary.lastAcknowledgedAt)
        }
      },
      agents: this.ownerAgents({ agentLimit, includeRetired }),
      activity: this.ownerActivity(activityLimit)
    };
  }

  close(): void {
    if (this.#stop.signal.aborted) return;
    this.#stop.abort();
    this.#db.close();
  }
}

function migratedAgents(legacyAgents: readonly LegacyAgent[], db: DatabaseSync): boolean {
  const count = numberOrZero(db.prepare("SELECT count(*) AS n FROM agents").get()?.n);
  if (count !== legacyAgents.length) return true;
  const seen = new Set(
    (db.prepare("SELECT agentId FROM agents").all() as unknown as { agentId: string }[]).map(
      (row) => row.agentId
    )
  );
  return legacyAgents.some((agent) => !seen.has(agent.agentId));
}
