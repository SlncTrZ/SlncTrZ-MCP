import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { ensureManagedStateLayout, managedStatePaths } from "../../src/owner/managed-state.js";
import { SacLifecycleManager } from "../../src/sac/lifecycle.js";
import { SAC_AGENT_CAPACITY, SacStore } from "../../src/sac/store.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});

async function temporaryStore(): Promise<{
  root: string;
  store: SacStore;
  manager: SacLifecycleManager;
}> {
  const root = await mkdtemp(join(tmpdir(), "slnctrz-sac-lifecycle-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const paths = managedStatePaths(root);
  await ensureManagedStateLayout(paths);
  const store = new SacStore(paths.sacDatabaseFile);
  cleanup.push(async () => store.close());
  return { root, store, manager: new SacLifecycleManager(store) };
}

describe("SAC lifecycle manager", () => {
  it("retires safely, preserves history, frees capacity and prevents old mailbox exposure", async () => {
    const { store, manager } = await temporaryStore();
    store.register("connection-a", "agent-a", "Agent A");
    store.register("connection-b", "agent-b", "Agent B");
    store.register("connection-c", "agent-c", "Agent C");
    const oldInbox = store.send("connection-a", "agent-b", "old-in-1", "old secret inbox");
    store.send("connection-b", "agent-a", "old-out-1", "old secret outbox");
    store.send("connection-b", "agent-c", "old-out-2", "old secret pending outbox");

    const retired = manager.retire("agent-b");
    expect(retired).toMatchObject({
      agentId: "agent-b",
      displayName: "Agent B",
      connectionId: "connection-b",
      connectionKind: "oauth",
      status: "retired"
    });
    expect(typeof retired.retiredAt).toBe("number");

    // The old connection can no longer use the retired identity or its mailbox.
    await expect(store.read("connection-b", "inbox", 0, 25, 0)).rejects.toThrow(
      "sac_registration_required"
    );
    expect(() => store.send("connection-b", "agent-a", "after-retire", "nope")).toThrow(
      "sac_registration_required"
    );
    expect(() => store.ack("connection-b", oldInbox.sequence)).toThrow("sac_registration_required");
    expect(store.listAgents("", 25).map((agent) => agent.agentId)).toEqual(["agent-a", "agent-c"]);
    expect(() => store.send("connection-a", "agent-b", "after-retire-2", "nope")).toThrow(
      "sac_recipient_not_found"
    );

    // A new connection may reclaim the public agent ID. It starts with a clean mailbox.
    store.register("connection-new", "agent-b", "New Agent B");
    expect((await store.read("connection-new", "inbox", 0, 25, 0)).messages).toEqual([]);
    expect((await store.read("connection-new", "outbox", 0, 25, 0)).messages).toEqual([]);
    expect(() => store.ack("connection-new", oldInbox.sequence)).toThrow("sac_message_not_found");
    expect(store.send("connection-new", "agent-a", "old-out-1", "fresh message")).toMatchObject({
      duplicate: false
    });

    // The old connection itself also gains a fresh slot without touching old history.
    store.register("connection-b", "agent-b2", "Agent B fresh");
    expect((await store.read("connection-b", "inbox", 0, 25, 0)).messages).toEqual([]);

    const overview = manager.overview();
    expect(overview.summary.agents).toEqual({
      active: 4,
      retired: 1,
      capacity: SAC_AGENT_CAPACITY,
      remaining: SAC_AGENT_CAPACITY - 4
    });
    expect(overview.summary.messages).toMatchObject({
      total: 4,
      pending: 4,
      pendingActive: 3,
      pendingRetired: 1
    });
    const historical = overview.agents.find(
      (agent) => agent.agentId === "agent-b" && agent.status === "retired"
    );
    expect(historical).toMatchObject({
      displayName: "Agent B",
      connectionId: "connection-b",
      mailbox: { sent: 2, received: 1, pendingInbox: 1, acknowledgedInbox: 0 }
    });
    const current = overview.agents.find(
      (agent) => agent.agentId === "agent-b" && agent.status === "active"
    );
    expect(current).toMatchObject({
      displayName: "New Agent B",
      mailbox: { sent: 1, received: 0, pendingInbox: 0, acknowledgedInbox: 0 }
    });
    expect(overview.activity.map((event) => event.type)).toEqual(
      expect.arrayContaining(["agent.registered", "agent.retired", "message.sent"])
    );
    const serialized = JSON.stringify(overview);
    expect(serialized).not.toContain("old secret");
    expect(serialized).not.toContain("clientMessageId");
    expect(serialized).not.toContain("content");

    // Alternate stats API supports limits and omits retired agents when requested.
    expect(manager.activity(2)).toHaveLength(2);
    expect(
      manager.agents({ includeRetired: false }).every((agent) => agent.status === "active")
    ).toBe(true);
    expect(() => manager.retire("missing")).toThrow("sac_agent_not_found");
    expect(() => manager.retire("agent-b")).not.toThrow();
    expect(() => manager.retire("agent-b")).toThrow("sac_agent_already_retired");
    expect(() => manager.retire("BAD ID")).toThrow("sac_invalid_agent_id");
  });

  it("stops an in-flight waiting poll when the identity is retired", async () => {
    const store = new SacStore(":memory:");
    cleanup.push(async () => store.close());
    store.register("connection-a", "agent-a", "Agent A");
    store.register("connection-b", "agent-b", "Agent B");
    const polling = store.read("connection-b", "inbox", 0, 25, 2000);
    await delay(50);
    store.retireAgent("agent-b", Date.now() + 1);
    await expect(polling).rejects.toThrow("sac_registration_required");
  });

  it("frees a full 512-agent directory slot after retirement", () => {
    const store = new SacStore(":memory:");
    cleanup.push(async () => store.close());
    for (let index = 0; index < SAC_AGENT_CAPACITY; index += 1) {
      const suffix = String(index).padStart(3, "0");
      store.register(`connection-${suffix}`, `agent-${suffix}`, `Agent ${suffix}`);
    }
    expect(() => store.register("connection-overflow", "agent-overflow", "Overflow")).toThrow(
      "sac_agent_capacity"
    );
    const manager = new SacLifecycleManager(store);
    manager.retire("agent-000");
    expect(store.ownerOverview().summary.agents).toMatchObject({
      active: 511,
      retired: 1,
      remaining: 1
    });
    expect(() => store.register("connection-overflow", "agent-overflow", "Overflow")).not.toThrow();
    expect(store.ownerOverview().summary.agents).toMatchObject({
      active: 512,
      retired: 1,
      remaining: 0
    });
  });

  it("migrates a v1 mailbox database while preserving messages and dedupe history", async () => {
    const root = await mkdtemp(join(tmpdir(), "slnctrz-sac-migration-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const paths = managedStatePaths(root);
    await ensureManagedStateLayout(paths);
    const legacy = new DatabaseSync(paths.sacDatabaseFile);
    legacy.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE agents (
        agentId TEXT PRIMARY KEY, connectionId TEXT NOT NULL UNIQUE, displayName TEXT NOT NULL
      ) STRICT;
      CREATE TABLE messages (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        fromAgentId TEXT NOT NULL REFERENCES agents(agentId),
        toAgentId TEXT NOT NULL REFERENCES agents(agentId),
        clientMessageId TEXT NOT NULL, content TEXT NOT NULL,
        sentAt INTEGER NOT NULL, acknowledgedAt INTEGER,
        UNIQUE(fromAgentId, clientMessageId)
      ) STRICT;`);
    legacy
      .prepare("INSERT INTO agents(agentId, connectionId, displayName) VALUES (?, ?, ?)")
      .run("legacy-a", "connection-a", "Legacy A");
    legacy
      .prepare("INSERT INTO agents(agentId, connectionId, displayName) VALUES (?, ?, ?)")
      .run("legacy-b", "connection-b", "Legacy B");
    legacy
      .prepare(
        `INSERT INTO messages(fromAgentId,toAgentId,clientMessageId,content,sentAt)
         VALUES ('legacy-a','legacy-b','m1','kept message',1700000000000)`
      )
      .run();
    legacy.exec(`CREATE INDEX IF NOT EXISTS sac_outbox ON messages(fromAgentId, sequence);
      UPDATE sqlite_sequence SET seq=42 WHERE name='messages'`);
    legacy.close();

    let store = new SacStore(paths.sacDatabaseFile);
    cleanup.push(async () => store.close());
    expect(await store.read("connection-b", "inbox", 0, 25, 0)).toMatchObject({
      messages: [
        {
          sequence: 1,
          fromAgentId: "legacy-a",
          toAgentId: "legacy-b",
          clientMessageId: "m1",
          content: "kept message",
          sentAt: 1700000000000
        }
      ]
    });
    expect(store.send("connection-a", "legacy-b", "m1", "kept message")).toEqual({
      sequence: 1,
      duplicate: true
    });
    const manager = new SacLifecycleManager(store);
    manager.retire("legacy-b");
    store.register("connection-new", "legacy-b", "Reclaimed B");
    expect((await store.read("connection-new", "inbox", 0, 25, 0)).messages).toEqual([]);
    const overview = manager.overview();
    expect(overview.summary.messages.pendingRetired).toBe(1);
    store.close();
    const inspected = new DatabaseSync(paths.sacDatabaseFile);
    const messageIndexes = (
      inspected
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type='index' AND tbl_name='messages' AND name LIKE 'sac_%'
           ORDER BY name`
        )
        .all() as unknown as { name: string }[]
    ).map((row) => row.name);
    inspected.close();
    expect(messageIndexes).toEqual([
      "sac_ack_retention",
      "sac_inbox",
      "sac_inbox_all",
      "sac_outbox"
    ]);
    store = new SacStore(paths.sacDatabaseFile);
    cleanup.push(async () => store.close());
    const reopened = store.ownerOverview();
    expect(reopened.summary.agents).toMatchObject({ active: 2, retired: 1 });
    expect(reopened.summary.messages.total).toBe(1);
    expect((await store.read("connection-new", "inbox", 0, 25, 0)).messages).toEqual([]);
    expect(store.send("connection-a", "legacy-b", "m2", "fresh after migration")).toEqual({
      sequence: 43,
      duplicate: false
    });
    expect(store.send("connection-a", "legacy-b", "m1", "kept message")).toEqual({
      sequence: 1,
      duplicate: true
    });
  });
});
