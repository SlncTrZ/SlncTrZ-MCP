import { setTimeout as delay } from "node:timers/promises";
import { closeSync, lstatSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ensureWindowsPrivateAcl } from "../shared/windows-private-acl.js";

export const SAC_MAX_WAIT_MS = 20_000;
export const SAC_MAX_PAGE = 25;
export const SAC_MAX_CONTENT = 4096;
export const SAC_AGENT_ID = /^[a-z][a-z0-9_-]{1,47}$/u;
export const SAC_CLIENT_MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const MAX_AGENTS = 512;
const MAX_MESSAGES = 20_000;
const MAX_PENDING_PER_INBOX = 1000;
const MAX_POLLS = 128;
const ACK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 250;

type Box = "inbox" | "outbox";
interface Agent {
  agentId: string;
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

export class SacError extends Error {}

export class SacStore {
  readonly #db: DatabaseSync;
  readonly #pollers = new Set<string>();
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
      this.#db.exec(`PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS agents (
          agentId TEXT PRIMARY KEY, connectionId TEXT NOT NULL UNIQUE, displayName TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS messages (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          fromAgentId TEXT NOT NULL REFERENCES agents(agentId),
          toAgentId TEXT NOT NULL REFERENCES agents(agentId),
          clientMessageId TEXT NOT NULL, content TEXT NOT NULL,
          sentAt INTEGER NOT NULL, acknowledgedAt INTEGER,
          UNIQUE(fromAgentId, clientMessageId)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS sac_inbox ON messages(toAgentId, sequence) WHERE acknowledgedAt IS NULL;
        CREATE INDEX IF NOT EXISTS sac_outbox ON messages(fromAgentId, sequence);
        CREATE INDEX IF NOT EXISTS sac_ack_retention ON messages(acknowledgedAt) WHERE acknowledgedAt IS NOT NULL;`);
    } catch (error) {
      this.#db.close();
      throw error;
    }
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

  #lookup(connectionId: string): Agent | undefined {
    return this.#db
      .prepare("SELECT agentId, displayName FROM agents WHERE connectionId=?")
      .get(connectionId) as Agent | undefined;
  }

  #actor(connectionId: string): Agent {
    const agent = this.#lookup(connectionId);
    if (agent === undefined) throw new SacError("sac_registration_required");
    return agent;
  }

  register(connectionId: string, agentId: string, displayName: string): Agent {
    return this.#transaction(() => {
      const existing = this.#lookup(connectionId);
      if (existing?.agentId === agentId) return existing;
      if (existing !== undefined) throw new SacError("sac_connection_already_registered");
      if (this.#db.prepare("SELECT 1 FROM agents WHERE agentId=?").get(agentId)) {
        throw new SacError("sac_agent_id_unavailable");
      }
      if (Number(this.#db.prepare("SELECT count(*) AS n FROM agents").get()?.n) >= MAX_AGENTS) {
        throw new SacError("sac_agent_capacity");
      }
      this.#db
        .prepare("INSERT INTO agents(agentId, connectionId, displayName) VALUES (?, ?, ?)")
        .run(agentId, connectionId, displayName);
      return { agentId, displayName };
    });
  }

  listAgents(afterAgentId: string, limit: number): Agent[] {
    // SAFETY: Both projected columns are non-null TEXT in the STRICT agents table.
    return this.#db
      .prepare("SELECT agentId, displayName FROM agents WHERE agentId>? ORDER BY agentId LIMIT ?")
      .all(afterAgentId, limit) as unknown as Agent[];
  }

  send(connectionId: string, to: string, clientMessageId: string, content: string) {
    return this.#transaction(() => {
      const from = this.#actor(connectionId).agentId;
      const now = Date.now();
      const previous = this.#db
        .prepare("SELECT * FROM messages WHERE fromAgentId=? AND clientMessageId=?")
        .get(from, clientMessageId) as Message | undefined;
      if (previous !== undefined) {
        if (previous.toAgentId !== to || previous.content !== content) {
          throw new SacError("sac_message_id_conflict");
        }
        return { sequence: previous.sequence, duplicate: true };
      }
      if (!this.#db.prepare("SELECT 1 FROM agents WHERE agentId=?").get(to)) {
        throw new SacError("sac_recipient_not_found");
      }
      this.#db
        .prepare("DELETE FROM messages WHERE acknowledgedAt <= ?")
        .run(now - ACK_RETENTION_MS);
      if (Number(this.#db.prepare("SELECT count(*) AS n FROM messages").get()?.n) >= MAX_MESSAGES) {
        throw new SacError("sac_message_capacity");
      }
      const pending = this.#db
        .prepare("SELECT count(*) AS n FROM messages WHERE toAgentId=? AND acknowledgedAt IS NULL")
        .get(to);
      if (Number(pending?.n) >= MAX_PENDING_PER_INBOX) throw new SacError("sac_inbox_capacity");
      const indexed = this.#db
        .prepare(
          `INSERT INTO messages
        (fromAgentId,toAgentId,clientMessageId,content,sentAt) VALUES(?,?,?,?,?)`
        )
        .run(from, to, clientMessageId, content, now);
      return { sequence: Number(indexed.lastInsertRowid), duplicate: false };
    });
  }

  #read(agentId: string, box: Box, after: number, limit: number) {
    const statement =
      box === "inbox"
        ? this.#db.prepare(
            "SELECT * FROM messages WHERE toAgentId=? AND acknowledgedAt IS NULL AND sequence>? ORDER BY sequence LIMIT ?"
          )
        : this.#db.prepare(
            "SELECT * FROM messages WHERE fromAgentId=? AND sequence>? ORDER BY sequence LIMIT ?"
          );
    // SAFETY: Each fixed query selects exactly the Message columns from the STRICT table.
    const messages = statement.all(agentId, after, limit) as unknown as Message[];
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
    const { agentId } = this.#actor(connectionId);
    const abort = AbortSignal.any([this.#stop.signal, ...(signal === undefined ? [] : [signal])]);
    abort.throwIfAborted();
    const initial = this.#read(agentId, box, after, limit);
    if (box === "outbox" || waitMs === 0 || initial.messages.length > 0) return initial;
    if (this.#pollers.size >= MAX_POLLS || this.#pollers.has(agentId)) {
      throw new SacError("sac_poll_capacity");
    }
    this.#pollers.add(agentId);
    try {
      const deadline = performance.now() + waitMs;
      let remaining = waitMs;
      while (remaining > 0) {
        await delay(Math.min(POLL_INTERVAL_MS, remaining), undefined, { signal: abort });
        abort.throwIfAborted();
        const result = this.#read(agentId, box, after, limit);
        if (result.messages.length > 0) return result;
        remaining = deadline - performance.now();
      }
      return initial;
    } finally {
      this.#pollers.delete(agentId);
    }
  }

  ack(connectionId: string, sequence: number): { acknowledged: true } {
    const to = this.#actor(connectionId).agentId;
    const change = this.#db
      .prepare(
        `UPDATE messages SET acknowledgedAt=COALESCE(acknowledgedAt, ?)
      WHERE sequence=? AND toAgentId=?`
      )
      .run(Date.now(), sequence, to);
    if (!change.changes) throw new SacError("sac_message_not_found");
    return { acknowledged: true };
  }

  close(): void {
    if (this.#stop.signal.aborted) return;
    this.#stop.abort();
    this.#db.close();
  }
}
