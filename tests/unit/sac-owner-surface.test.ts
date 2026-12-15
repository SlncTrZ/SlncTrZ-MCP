import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOwnerSecretHash } from "../../src/auth/owner-verifier.js";
import { ensureManagedStateLayout, managedStatePaths } from "../../src/owner/managed-state.js";
import { SAC_OWNER_API_BASE, SAC_OWNER_PAGE_PATH, sacPageHtml } from "../../src/owner/sac-page.js";
import { createOwnerWebConsole } from "../../src/owner/web-console.js";
import { compilePolicyDocument } from "../../src/policy/policy-config.js";
import { buildActivePolicySnapshot } from "../../src/policy/policy-snapshot.js";
import { SacLifecycleManager } from "../../src/sac/lifecycle.js";
import { SacStore } from "../../src/sac/store.js";

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});

describe("SAC owner page and API", () => {
  it("renders the SAC lifecycle page with authenticated Owner request wiring", () => {
    const html = sacPageHtml();
    expect(SAC_OWNER_PAGE_PATH).toBe("/agents-chat/agents");
    expect(SAC_OWNER_API_BASE).toBe("/owner/api/sac");
    expect(html).toContain("<h1>SAC agent lifecycle</h1>");
    expect(html).toContain("const API='/owner/api/sac'");
    expect(html).toContain('id="stat-active"');
    expect(html).toContain('id="stat-pending"');
    expect(html).toContain('id="agent-list"');
    expect(html).toContain('id="activity-list"');
    expect(html).toContain('id="page-error"');
    expect(html).toContain("/retire");
    expect(html).toContain("method:'POST'");
    expect(html).toContain("ownerSession.request");
    expect(html).toContain("textContent");
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("message.content");
    expect(html).not.toContain("clientMessageId");
    expect(html).toContain('href="/agents-chat"');
    expect(html).toContain("@media(max-width:640px)");
    expect(html).toContain("@media(prefers-reduced-motion:reduce)");
  });

  it("serves SAC stats/activity, enforces CSRF, retires once and reports stale/promotion profile errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "slnctrz-sac-owner-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const paths = managedStatePaths(root);
    await ensureManagedStateLayout(paths);
    const snapshot = buildActivePolicySnapshot(
      await compilePolicyDocument({ schemaVersion: 2, paths: [root], authorityMode: "restricted" })
    );
    const store = new SacStore(paths.sacDatabaseFile);
    cleanup.push(async () => store.close());
    const sac = new SacLifecycleManager(store);
    store.register("connection-a", "agent-a", "Agent A");
    store.register("connection-b", "agent-b", "Agent B");
    store.send("connection-a", "agent-b", "m1", "private body must not leak");
    const profileCalls: { grantId: string; profile: "full" | "gateway-only" }[] = [];
    const web = createOwnerWebConsole({
      ownerSecretHash: createOwnerSecretHash("owner sac passphrase"),
      policyStore: {
        capture: () => snapshot,
        async reload() {
          return {
            activated: true,
            previousVersion: snapshot.version,
            activeVersion: snapshot.version,
            riskIncrease: false,
            result: "activated" as const
          };
        }
      },
      statePaths: paths,
      mutation: {
        async apply() {
          return {
            activated: true,
            previousVersion: snapshot.version,
            activeVersion: snapshot.version,
            riskIncrease: false,
            result: "activated" as const
          };
        },
        async validate() {
          return { valid: true as const, pathCount: 1 };
        }
      },
      secureCookies: false,
      connections: {
        listConnections: () => [
          {
            grantId: "grant-full",
            connectionId: "grant-full",
            clientId: "client-1",
            label: "Agent 1",
            resource: "https://gateway.test/mcp",
            scopes: ["mcp:tools"],
            surfaceProfile: "full" as const,
            profileCeiling: "full" as const,
            createdAt: 1,
            lastSeenAt: 2
          }
        ],
        setGrantProfile(grantId, profile) {
          if (grantId === "grant-missing") throw new Error("oauth_grant_not_found");
          if (grantId === "grant-gateway") throw new Error("gateway_only_grant_cannot_be_promoted");
          profileCalls.push({ grantId, profile });
        },
        setClientDefault() {
          // Not exercised by this focused regression.
        },
        setConnectionLabel() {
          // Not exercised by this focused regression.
        },
        revokeGrant: () => false
      },
      sac,
      productInfo: {
        version: "0.5.0",
        buildCommit: "test",
        stateRoot: root,
        ownerPassphraseFile: paths.ownerPassphraseFile
      }
    });
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      void web
        .handle(req, res, pathname)
        .then((handled) => {
          if (!handled) {
            res.statusCode = 404;
            res.end();
          }
        })
        .catch(() => {
          if (!res.headersSent) res.statusCode = 500;
          if (!res.writableEnded) res.end();
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    );
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("missing listener");
    const origin = `http://127.0.0.1:${address.port}`;

    const page = await fetch(`${origin}${SAC_OWNER_PAGE_PATH}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("SAC agent lifecycle");
    const debatePage = await (await fetch(`${origin}/agents-chat`)).text();
    expect(debatePage).toContain('href="/agents-chat/agents"');
    expect((await fetch(`${origin}/owner/api/sac/overview`)).status).toBe(401);
    expect((await fetch(`${origin}/owner/api/sac/activity`)).status).toBe(401);

    const login = await fetch(`${origin}/owner/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: "owner sac passphrase" })
    });
    const cookie = login.headers.get("set-cookie") ?? "";
    const { csrf } = (await login.json()) as { csrf: string };
    const headers = { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf };

    const overview = await fetch(`${origin}/owner/api/sac/overview`, { headers: { cookie } });
    expect(overview.status).toBe(200);
    const overviewText = await overview.text();
    expect(overviewText).not.toContain("private body must not leak");
    expect(overviewText).not.toContain("clientMessageId");
    expect(overviewText).not.toContain("content");
    const parsedOverview = JSON.parse(overviewText) as {
      summary: unknown;
      agents: unknown[];
      activity: { type: string }[];
    };
    expect(parsedOverview).toMatchObject({
      summary: {
        agents: { active: 2, retired: 0, capacity: 512, remaining: 510 },
        messages: { total: 1, pending: 1, pendingActive: 1, pendingRetired: 0 }
      }
    });
    expect(parsedOverview.agents).toHaveLength(2);
    expect(parsedOverview.activity.map((event) => event.type)).toEqual(
      expect.arrayContaining(["agent.registered", "message.sent"])
    );

    const activity = await fetch(`${origin}/owner/api/sac/activity?limit=1`, {
      headers: { cookie }
    });
    expect(await activity.json()).toMatchObject({
      activity: [{ type: "message.sent", sequence: 1 }]
    });
    const activeAgents = await fetch(`${origin}/owner/api/sac/agents?includeRetired=false`, {
      headers: { cookie }
    });
    expect(await activeAgents.json()).toMatchObject({
      agents: [{ agentId: "agent-a" }, { agentId: "agent-b" }]
    });
    expect(
      (await fetch(`${origin}/owner/api/sac/overview?activityLimit=0`, { headers: { cookie } }))
        .status
    ).toBe(400);

    const noCsrf = await fetch(`${origin}/owner/api/sac/agents/agent-b/retire`, {
      method: "POST",
      headers: { cookie }
    });
    expect(noCsrf.status).toBe(403);
    const missing = await fetch(`${origin}/owner/api/sac/agents/missing/retire`, {
      method: "POST",
      headers
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "sac_agent_not_found" } });
    const invalid = await fetch(`${origin}/owner/api/sac/agents/BAD/retire`, {
      method: "POST",
      headers
    });
    expect(invalid.status).toBe(400);
    const retired = await fetch(`${origin}/owner/api/sac/agents/agent-b/retire`, {
      method: "POST",
      headers,
      body: "{}"
    });
    expect(retired.status).toBe(200);
    expect(await retired.json()).toMatchObject({
      agentId: "agent-b",
      status: "retired",
      connectionKind: "oauth"
    });
    const second = await fetch(`${origin}/owner/api/sac/agents/agent-b/retire`, {
      method: "POST",
      headers,
      body: "{}"
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ error: { code: "sac_agent_already_retired" } });
    expect(store.ownerOverview().summary.messages.pendingRetired).toBe(1);

    const staleProfile = await fetch(`${origin}/owner/api/connections/profile`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ grantId: "grant-missing", surfaceProfile: "gateway-only" })
    });
    expect(staleProfile.status).toBe(404);
    expect(await staleProfile.json()).toMatchObject({ error: { code: "unknown_grant" } });
    const promoted = await fetch(`${origin}/owner/api/connections/profile`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ grantId: "grant-gateway", surfaceProfile: "full" })
    });
    expect(promoted.status).toBe(409);
    expect(await promoted.json()).toMatchObject({
      error: { code: "gateway_only_grant_cannot_be_promoted" }
    });
    const changed = await fetch(`${origin}/owner/api/connections/profile`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ grantId: "grant-full", surfaceProfile: "gateway-only" })
    });
    expect(changed.status).toBe(200);
    expect(profileCalls).toEqual([{ grantId: "grant-full", profile: "gateway-only" }]);
  });
});
