import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { createOwnerSecretHash } from "../../src/auth/owner-verifier.js";
import { DebateError } from "../../src/debate/index.js";
import { managedStatePaths } from "../../src/owner/managed-state.js";
import { createOwnerWebConsole } from "../../src/owner/web-console.js";
import { compilePolicyDocument } from "../../src/policy/policy-config.js";
import { buildActivePolicySnapshot } from "../../src/policy/policy-snapshot.js";

const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});

describe("Owner v0.3.3 connection and Debate surfaces", () => {
  it("serves /debate and manages profiles/debates only through an authenticated Owner session", async () => {
    const root = await mkdtemp(join(tmpdir(), "slnctrz-owner-v033-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const paths = managedStatePaths(root);
    await writeFile(
      paths.commandCatalogFile,
      JSON.stringify({ shell: { allowlist: { added: [] } } }),
      "utf8"
    );
    const snapshot = buildActivePolicySnapshot(
      await compilePolicyDocument({ schemaVersion: 2, paths: [root], authorityMode: "restricted" })
    );

    const profiles: { grantId: string; profile: "full" | "gateway-only" }[] = [];
    const defaults: { clientId: string; profile: "full" | "gateway-only" }[] = [];
    const labels: { grantId: string; label: string }[] = [];
    const revokedGrants: string[] = [];
    const ownerStops: string[] = [];
    const ownerResumes: string[] = [];
    const ownerStarts: string[] = [];
    const ownerDeletes: string[] = [];
    const ownerCreates: { topic: string; waitForOwner?: boolean }[] = [];
    const web = createOwnerWebConsole({
      ownerSecretHash: createOwnerSecretHash("owner v033 passphrase"),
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
            grantId: "grant-1",
            connectionId: "grant-1",
            clientId: "client-1",
            resource: "https://gateway.test/mcp",
            scopes: ["mcp:tools"],
            surfaceProfile: "full" as const,
            profileCeiling: "full" as const,
            label: "Agent 1",
            createdAt: 1,
            lastSeenAt: 2
          }
        ],
        setGrantProfile(grantId, profile) {
          profiles.push({ grantId, profile });
        },
        setToolNaming(grantId, profile) {
          expect(grantId).toBe("grant-1");
          expect(profile).toBe("underscore");
        },
        setProviders(grantId, providers) {
          if (grantId !== "grant-1") throw new Error("oauth_grant_not_found");
          expect(providers).toEqual(["sample"]);
        },
        setResultDelivery(grantId, delivery) {
          if (grantId !== "grant-1") throw new Error("oauth_grant_not_found");
          if (delivery !== "structured" && delivery !== "full-content")
            throw new Error("invalid_result_delivery");
        },
        setClientDefault(clientId, profile) {
          defaults.push({ clientId, profile });
        },
        setConnectionLabel(grantId, label) {
          labels.push({ grantId, label });
        },
        revokeGrant(grantId) {
          if (grantId !== "grant-1") return false;
          revokedGrants.push(grantId);
          return true;
        }
      },
      debates: {
        createAsOwner: (input: {
          topic: string;
          maxTurns: number;
          maxParticipants?: number;
          waitForOwner?: boolean;
        }) => {
          ownerCreates.push({
            topic: input.topic,
            ...(input.waitForOwner === undefined ? {} : { waitForOwner: input.waitForOwner })
          });
          return {
            debateId: "owner-created",
            topic: input.topic,
            status: "waiting" as const,
            sequence: 0,
            maxTurns: input.maxTurns,
            maxParticipants: input.maxParticipants ?? 2,
            completedTurns: 0,
            finalizerRole: "joiner" as const,
            finalizerParticipantId: null,
            currentParticipantId: null,
            turnAssignedAt: null,
            pickupDeadlineAt: null,
            turnAcknowledgedAt: null,
            responseDeadlineAt: null,
            pauseReason: null,
            waitForOwner: input.waitForOwner ?? false,
            createdAt: "2026-09-20T15:00:00.000Z",
            updatedAt: "2026-09-20T15:00:00.000Z",
            completedAt: null,
            stoppedAt: null,
            participants: [],
            messages: []
          };
        },
        listForOwner: () => [
          {
            debateId: "debate-1",
            topic: "Owner debate",
            status: "active" as const,
            sequence: 1,
            maxTurns: 4,
            maxParticipants: 2,
            joined: 2,
            joinable: false,
            waitForOwner: false,
            completedTurns: 1,
            finalizerParticipantId: "p1",
            currentParticipantId: "p2",
            pickupDeadlineAt: null,
            responseDeadlineAt: "2026-09-20T15:30:00.000Z",
            pauseReason: null,
            createdAt: "2026-09-20T15:00:00.000Z",
            updatedAt: "2026-09-20T15:01:00.000Z",
            completedAt: null,
            stoppedAt: null,
            participants: []
          }
        ],
        readForOwner: (debateId, afterSequence) => ({
          debateId,
          topic: "Owner debate",
          status: "active" as const,
          sequence: 1,
          maxTurns: 4,
          maxParticipants: 2,
          completedTurns: 1,
          finalizerRole: "creator" as const,
          finalizerParticipantId: "p1",
          currentParticipantId: "p2",
          turnAssignedAt: "2026-09-20T15:01:00.000Z",
          pickupDeadlineAt: null,
          turnAcknowledgedAt: "2026-09-20T15:01:01.000Z",
          responseDeadlineAt: "2026-09-20T15:30:00.000Z",
          pauseReason: null,
          waitForOwner: false,
          createdAt: "2026-09-20T15:00:00.000Z",
          updatedAt: "2026-09-20T15:01:00.000Z",
          completedAt: null,
          stoppedAt: null,
          participants: [],
          messages:
            afterSequence === 1
              ? []
              : [
                  {
                    sequence: 1,
                    participantId: "p1",
                    nickname: "Agent",
                    clientMessageId: "m1",
                    content: "First",
                    isFinal: false,
                    createdAt: "2026-09-20T15:01:00.000Z"
                  }
                ]
        }),
        stopAsOwner: (debateId) => {
          ownerStops.push(debateId);
          return {
            debateId,
            topic: "Owner debate",
            status: "stopped" as const,
            sequence: 1,
            maxTurns: 4,
            maxParticipants: 2,
            completedTurns: 1,
            finalizerRole: "creator" as const,
            finalizerParticipantId: "p1",
            currentParticipantId: null,
            turnAssignedAt: null,
            pickupDeadlineAt: null,
            turnAcknowledgedAt: null,
            responseDeadlineAt: null,
            pauseReason: null,
            waitForOwner: false,
            createdAt: "2026-09-20T15:00:00.000Z",
            updatedAt: "2026-09-20T15:02:00.000Z",
            completedAt: null,
            stoppedAt: "2026-09-20T15:02:00.000Z",
            participants: [],
            messages: []
          };
        },
        deleteAsOwner: (debateId) => {
          if (debateId === "missing") throw new DebateError("debate_not_found", "gone");
          if (debateId === "live") throw new DebateError("delete_not_allowed", "stop first");
          ownerDeletes.push(debateId);
          return { debateId };
        },
        resumeAsOwner: (debateId) => {
          ownerResumes.push(debateId);
          return {
            debateId,
            topic: "Owner debate",
            status: "active" as const,
            sequence: 1,
            maxTurns: 4,
            maxParticipants: 2,
            completedTurns: 1,
            finalizerRole: "creator" as const,
            finalizerParticipantId: "p1",
            currentParticipantId: "p2",
            turnAssignedAt: "2026-09-20T15:03:00.000Z",
            pickupDeadlineAt: "2026-09-20T15:05:00.000Z",
            turnAcknowledgedAt: null,
            responseDeadlineAt: null,
            pauseReason: null,
            waitForOwner: false,
            createdAt: "2026-09-20T15:00:00.000Z",
            updatedAt: "2026-09-20T15:03:00.000Z",
            completedAt: null,
            stoppedAt: null,
            participants: [],
            messages: []
          };
        },
        startAsOwner: (debateId) => {
          ownerStarts.push(debateId);
          return {
            debateId,
            topic: "Owner lobby",
            status: "active" as const,
            sequence: 0,
            maxTurns: 4,
            maxParticipants: 2,
            completedTurns: 0,
            finalizerRole: "joiner" as const,
            finalizerParticipantId: null,
            currentParticipantId: "p1",
            turnAssignedAt: "2026-09-20T15:04:00.000Z",
            pickupDeadlineAt: "2026-09-20T15:06:00.000Z",
            turnAcknowledgedAt: null,
            responseDeadlineAt: null,
            pauseReason: null,
            waitForOwner: true,
            createdAt: "2026-09-20T15:00:00.000Z",
            updatedAt: "2026-09-20T15:04:00.000Z",
            completedAt: null,
            stoppedAt: null,
            participants: [],
            messages: []
          };
        }
      }
    });

    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      void web.handle(req, res, pathname).then((handled) => {
        if (!handled) {
          res.statusCode = 404;
          res.end();
        }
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

    const debatePage = await fetch(`${origin}/debate`);
    expect(debatePage.status).toBe(200);
    expect(await debatePage.text()).toContain(">Debate</");

    const ownerPage = await (await fetch(`${origin}/owner`)).text();
    expect(ownerPage).toContain('id="connections"');
    expect(ownerPage).toContain('id="toggle-connections"');
    expect(ownerPage).toContain('id="toggle-paths"');
    expect(ownerPage).toContain('id="toggle-mcp"');
    expect(ownerPage).toContain('id="connections-body" class="collapsible"');
    expect(ownerPage).toContain("/owner/api/connections/profile");
    expect(ownerPage).not.toContain("/owner/api/connections/default");
    expect(ownerPage).not.toContain("Save as default for future grants of this client");
    expect(ownerPage).toContain("/owner/api/connections/label");
    expect(ownerPage).toContain("Delete connection ");
    expect(ownerPage).toContain('href="/agents-chat"');

    // Exercise the actual page callback: an Apply button named "confirm" must not shadow
    // the browser confirmation used by Delete.
    const renderBody = ownerPage
      .split("function renderConnections(list)")[1]
      ?.split("async function refresh()")[0];
    expect(renderBody).toBeDefined();
    const errorHelpers = ownerPage
      .split("function showError")[1]
      ?.split("function renderOverview")[0];
    expect(errorHelpers).toBeDefined();
    let deleteClick: (() => Promise<void>) | undefined;
    const pageCalls: { path: string; method: string | undefined; body: string | undefined }[] = [];
    const node = () => ({
      classList: { add: () => undefined, remove: () => undefined, contains: () => true },
      append: () => undefined,
      appendChild: () => undefined,
      replaceChildren: () => undefined,
      setAttribute: () => undefined,
      addEventListener: () => undefined,
      focus: () => undefined,
      select: () => undefined,
      value: "",
      textContent: ""
    });
    runInNewContext(
      "function showError" +
        errorHelpers +
        "function namingControl" +
        ownerPage.split("function namingControl")[1]?.split("function renderConnections")[0] +
        "function renderConnections(list)" +
        renderBody +
        ";renderConnections([{grantId:'grant-1',label:'Agent 1',surfaceProfile:'full'}]);",
      {
        document: { createElement: node },
        q: () => node(),
        btn: (label: string, _className: string, callback: () => Promise<void>) => {
          if (label === "Delete") deleteClick = callback;
          return node();
        },
        api: async (path: string, options: { method?: string; body?: string }) => {
          pageCalls.push({ path, method: options.method, body: options.body });
        },
        refresh: async () => undefined,
        window: { confirm: () => true },
        String,
        JSON
      }
    );
    expect(deleteClick).toBeDefined();
    await deleteClick?.();
    expect(pageCalls).toEqual([
      {
        path: "/owner/api/connections",
        method: "DELETE",
        body: JSON.stringify({ grantId: "grant-1" })
      }
    ]);

    expect((await fetch(`${origin}/owner/api/connections`)).status).toBe(401);
    expect(
      (
        await fetch(`${origin}/owner/api/connections`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ grantId: "grant-1" })
        })
      ).status
    ).toBe(401);
    expect((await fetch(`${origin}/owner/api/debates`)).status).toBe(401);

    const login = await fetch(`${origin}/owner/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: "owner v033 passphrase" })
    });
    const cookie = login.headers.get("set-cookie") ?? "";
    const { csrf } = (await login.json()) as { csrf: string };

    const connections = await fetch(`${origin}/owner/api/connections`, { headers: { cookie } });
    expect(await connections.json()).toEqual({
      connections: [
        expect.objectContaining({
          grantId: "grant-1",
          clientId: "client-1",
          surfaceProfile: "full"
        })
      ]
    });

    const profile = await fetch(`${origin}/owner/api/connections/profile`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ grantId: "grant-1", surfaceProfile: "gateway-only" })
    });
    expect(profile.status).toBe(200);
    expect(profiles).toEqual([{ grantId: "grant-1", profile: "gateway-only" }]);

    const choose = async (providers: string[], grantId = "grant-1", token = csrf) =>
      fetch(`${origin}/owner/api/connections/providers`, {
        method: "PUT",
        headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": token },
        body: JSON.stringify({ grantId, providers })
      });
    expect((await choose(["sample"], "grant-1", "invalid")).status).toBe(403);
    expect((await choose(["sample", "sample"])).status).toBe(400);
    expect((await choose(["sample"], "gone")).status).toBe(404);
    expect((await choose(["sample"])).status).toBe(200);
    const naming = (toolNaming: string, token = csrf) =>
      fetch(`${origin}/owner/api/connections/tool-naming`, {
        method: "PUT",
        headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": token },
        body: JSON.stringify({ grantId: "grant-1", toolNaming })
      });
    expect((await naming("underscore", "bad")).status).toBe(403);
    expect((await naming("invalid")).status).toBe(400);
    expect((await naming("underscore")).status).toBe(200);
    const deliveryEndpoint = origin + "/owner/api/connections/result-delivery";
    expect(
      (
        await fetch(deliveryEndpoint, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ grantId: "grant-1", resultDelivery: "full-content" })
        })
      ).status
    ).toBe(401);
    expect(
      (
        await fetch(deliveryEndpoint, {
          method: "PUT",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({ grantId: "grant-1", resultDelivery: "full-content" })
        })
      ).status
    ).toBe(403);
    const deliveryHeaders = { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf };
    const deliveryResponse = await fetch(deliveryEndpoint, {
      method: "PUT",
      headers: deliveryHeaders,
      body: JSON.stringify({ grantId: "grant-1", resultDelivery: "full-content" })
    });
    expect(deliveryResponse.status).toBe(200);
    expect(await deliveryResponse.json()).toEqual({
      grantId: "grant-1",
      resultDelivery: "full-content"
    });
    expect(
      (
        await fetch(deliveryEndpoint, {
          method: "PUT",
          headers: deliveryHeaders,
          body: JSON.stringify({ grantId: "grant-1", resultDelivery: "invalid" })
        })
      ).status
    ).toBe(400);
    expect(
      (
        await fetch(deliveryEndpoint, {
          method: "PUT",
          headers: deliveryHeaders,
          body: JSON.stringify({ grantId: "missing", resultDelivery: "structured" })
        })
      ).status
    ).toBe(404);

    const clientDefault = await fetch(`${origin}/owner/api/connections/default`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ clientId: "client-1", surfaceProfile: "full" })
    });
    expect(clientDefault.status).toBe(200);
    expect(defaults).toEqual([{ clientId: "client-1", profile: "full" }]);

    const rename = await fetch(`${origin}/owner/api/connections/label`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ grantId: "grant-1", label: "Web chat" })
    });
    expect(rename.status).toBe(200);
    expect(await rename.json()).toEqual({ grantId: "grant-1", label: "Web chat" });
    expect(labels).toEqual([{ grantId: "grant-1", label: "Web chat" }]);

    const badRename = await fetch(`${origin}/owner/api/connections/label`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ grantId: "grant-1", label: "" })
    });
    expect(badRename.status).toBe(400);
    expect(labels).toHaveLength(1);

    const missingCsrfDelete = await fetch(`${origin}/owner/api/connections`, {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ grantId: "grant-1" })
    });
    expect(missingCsrfDelete.status).toBe(403);
    expect(revokedGrants).toHaveLength(0);

    const missingGrantId = await fetch(`${origin}/owner/api/connections`, {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({})
    });
    expect(missingGrantId.status).toBe(400);

    const unknownGrantDelete = await fetch(`${origin}/owner/api/connections`, {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ grantId: "grant-unknown" })
    });
    expect(unknownGrantDelete.status).toBe(404);
    expect(revokedGrants).toHaveLength(0);

    const deletedConnection = await fetch(`${origin}/owner/api/connections`, {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ grantId: "grant-1" })
    });
    expect(deletedConnection.status).toBe(200);
    expect(await deletedConnection.json()).toEqual({ grantId: "grant-1", revoked: true });
    expect(revokedGrants).toEqual(["grant-1"]);

    const debates = await fetch(`${origin}/owner/api/debates`, { headers: { cookie } });
    expect(await debates.json()).toEqual({
      debates: [expect.objectContaining({ debateId: "debate-1", status: "active" })]
    });

    const createdLobby = await fetch(`${origin}/owner/api/debates`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({
        topic: "Owner lobby",
        maxTurns: 4,
        maxParticipants: 2,
        waitForOwner: true
      })
    });
    expect(createdLobby.status).toBe(201);
    expect(await createdLobby.json()).toMatchObject({
      debateId: "owner-created",
      status: "waiting",
      waitForOwner: true
    });
    expect(ownerCreates).toEqual([{ topic: "Owner lobby", waitForOwner: true }]);

    const invalidWaitFlag = await fetch(`${origin}/owner/api/debates`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: JSON.stringify({ topic: "Bad flag", maxTurns: 4, waitForOwner: "yes" })
    });
    expect(invalidWaitFlag.status).toBe(400);

    const start = await fetch(`${origin}/owner/api/debates/owner-created/start`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: "{}"
    });
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({ debateId: "owner-created", status: "active" });
    expect(ownerStarts).toEqual(["owner-created"]);

    const delta = await fetch(`${origin}/owner/api/debates/debate-1?afterSequence=1`, {
      headers: { cookie }
    });
    expect(await delta.json()).toMatchObject({ debateId: "debate-1", messages: [] });

    const stop = await fetch(`${origin}/owner/api/debates/debate-1/stop`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: "{}"
    });
    expect(stop.status).toBe(200);
    expect(ownerStops).toEqual(["debate-1"]);

    const resume = await fetch(`${origin}/owner/api/debates/debate-1/resume`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-slnctrz-csrf": csrf },
      body: "{}"
    });
    expect(resume.status).toBe(200);
    expect(ownerResumes).toEqual(["debate-1"]);

    const deleted = await fetch(`${origin}/owner/api/debates/debate-1`, {
      method: "DELETE",
      headers: { cookie, "x-slnctrz-csrf": csrf }
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ debateId: "debate-1" });
    expect(ownerDeletes).toEqual(["debate-1"]);

    const missing = await fetch(`${origin}/owner/api/debates/missing`, {
      method: "DELETE",
      headers: { cookie, "x-slnctrz-csrf": csrf }
    });
    expect(missing.status).toBe(404);

    const live = await fetch(`${origin}/owner/api/debates/live`, {
      method: "DELETE",
      headers: { cookie, "x-slnctrz-csrf": csrf }
    });
    expect(live.status).toBe(409);
    expect(ownerDeletes).toEqual(["debate-1"]);
  });
});
