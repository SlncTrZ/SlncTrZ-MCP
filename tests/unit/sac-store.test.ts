import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SacStore } from "../../src/sac/store.js";
import { ensureManagedStateLayout, managedStatePaths } from "../../src/owner/managed-state.js";

it("redelivers an unacknowledged message across restart and prevents duplicate delivery on retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "slnctrz-sac-"));
  let store: SacStore | undefined;
  try {
    const paths = managedStatePaths(root);
    await ensureManagedStateLayout(paths);
    expect(paths.sacDirectory).toBe(join(root, "SlncTrZ_Agents_Chat"));
    store = new SacStore(paths.sacDatabaseFile);
    store.register("connection-a", "agent-a", "Agent A");
    store.register("connection-b", "agent-b", "Agent B");
    store.register("connection-c", "agent-c", "Agent C");
    const receipt = store.send("connection-a", "agent-b", "request-1", "hello");
    expect((await store.read("connection-b", "inbox", 0, 25, 0)).messages).toHaveLength(1);
    store.close();
    await ensureManagedStateLayout(paths);
    store = new SacStore(paths.sacDatabaseFile);
    expect(store.send("connection-a", "agent-b", "request-1", "hello")).toEqual({
      ...receipt,
      duplicate: true
    });
    const reopened = store;
    expect(() => reopened.send("connection-a", "agent-b", "request-1", "changed")).toThrow(
      "sac_message_id_conflict"
    );
    expect((await store.read("connection-c", "inbox", 0, 25, 0)).messages).toEqual([]);
    expect((await store.read("connection-c", "outbox", 0, 25, 0)).messages).toEqual([]);
    expect(() => reopened.ack("connection-c", receipt.sequence)).toThrow("sac_message_not_found");
    expect((await store.read("connection-b", "inbox", 0, 25, 0)).messages).toMatchObject([
      { sequence: receipt.sequence, fromAgentId: "agent-a", content: "hello" }
    ]);
    expect(store.ack("connection-b", receipt.sequence)).toEqual({ acknowledged: true });
    expect(store.ack("connection-b", receipt.sequence)).toEqual({ acknowledged: true });
    store.close();
    store = new SacStore(paths.sacDatabaseFile);
    expect((await store.read("connection-b", "inbox", 0, 25, 0)).messages).toEqual([]);
    const sent = (await store.read("connection-a", "outbox", 0, 25, 0)).messages;
    expect(sent).toHaveLength(1);
    expect(typeof sent[0]?.acknowledgedAt).toBe("number");
  } finally {
    store?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("bounds one waiting poll per identity and releases it on cancellation and shutdown", async () => {
  const store = new SacStore(":memory:");
  try {
    store.register("connection-a", "agent-a", "Agent A");
    const abort = new AbortController();
    const polling = store.read("connection-a", "inbox", 0, 25, 2000, abort.signal);
    await expect(store.read("connection-a", "inbox", 0, 25, 2000)).rejects.toThrow(
      "sac_poll_capacity"
    );
    abort.abort();
    await expect(polling).rejects.toMatchObject({ name: "AbortError" });
    const again = store.read("connection-a", "inbox", 0, 25, 2000);
    store.close();
    await expect(again).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    store.close();
  }
});
