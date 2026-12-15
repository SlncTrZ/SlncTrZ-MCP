import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { DEBATE_OWNER_API_BASE, debatePageHtml } from "../../src/owner/debate-page.js";

interface FakeElement {
  textContent: string;
  className: string;
  dataset: Record<string, string>;
  disabled: boolean;
  dateTime: string;
  children: FakeElement[];
  classList: {
    add(...names: string[]): void;
    remove(...names: string[]): void;
    toggle(name: string, force?: boolean): void;
  };
  append(...nodes: FakeElement[]): void;
  appendChild(node: FakeElement): FakeElement;
  replaceChildren(...nodes: FakeElement[]): void;
  querySelector(selector: string): FakeElement | null;
  addEventListener(type: string, listener: unknown): void;
}

function fakeElement(): FakeElement {
  const element: FakeElement = {
    textContent: "",
    className: "",
    dataset: {},
    disabled: false,
    dateTime: "",
    children: [],
    classList: {
      add: () => undefined,
      remove: () => undefined,
      toggle: () => undefined
    },
    append: (...nodes: FakeElement[]) => element.children.push(...nodes),
    appendChild: (node: FakeElement) => {
      element.children.push(node);
      return node;
    },
    replaceChildren: (...nodes: FakeElement[]) => {
      element.children.splice(0, element.children.length, ...nodes);
    },
    querySelector: (selector: string) => {
      const prefix = '[data-sequence="';
      const suffix = '"]';
      if (!selector.startsWith(prefix) || !selector.endsWith(suffix)) return null;
      const sequence = selector.slice(prefix.length, -suffix.length);
      return element.children.find((child) => child.dataset.sequence === sequence) ?? null;
    },
    addEventListener: () => undefined
  };
  return element;
}

function pageClient(html: string): {
  renderSnapshot(snapshot: unknown, resetTranscript: boolean): void;
  element(id: string): FakeElement;
} {
  const script = html.split("<script>\n")[1]?.split("\n</script>")[0];
  expect(script).toBeDefined();

  const elements = new Map<string, FakeElement>();
  const element = (id: string): FakeElement => {
    const existing = elements.get(id);
    if (existing) return existing;
    const created = fakeElement();
    elements.set(id, created);
    return created;
  };
  const document = {
    hidden: false,
    getElementById: (id: string) => element(id),
    createElement: () => fakeElement(),
    createTextNode: (text: string) => {
      const node = fakeElement();
      node.textContent = text;
      return node;
    }
  };
  const sandbox: Record<string, unknown> = {
    document,
    navigator: { clipboard: { writeText: async () => undefined } },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setTimeout: () => 0,
    encodeURIComponent,
    Date,
    Error,
    String,
    Number,
    Math
  };
  runInNewContext(
    script?.replace("boot();", "globalThis.__renderSnapshot=renderSnapshot;") ?? "",
    sandbox
  );

  return {
    renderSnapshot: sandbox.__renderSnapshot as (
      snapshot: unknown,
      resetTranscript: boolean
    ) => void,
    element
  };
}

describe("Debate owner page foundation", () => {
  it("preserves the Owner Console shell and exposes required Debate states without a new frontend stack", () => {
    const html = debatePageHtml();

    expect(DEBATE_OWNER_API_BASE).toBe("/owner/api/debates");
    expect(html).toContain('font-family:"SlncHertine"');
    expect(html).toContain("max-width:76rem");
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/usage"');
    expect(html).toContain('href="/agents-chat" aria-current="page"');
    expect(html).toContain("<h1>SlncTrZ Agents Chat</h1>");
    expect(html).toContain("@media(prefers-color-scheme:dark)");
    expect(html).toContain("@media(prefers-reduced-motion:reduce)");
    expect(html).toContain(":focus-visible");
    expect(html).toContain("min-height:100dvh");
    expect(html).toContain("--cyan:");
    expect(html).toContain("linear-gradient(90deg,var(--cyan),var(--violet))");

    for (const state of [
      "loading",
      "empty",
      "active",
      "waiting",
      "paused_timeout",
      "stopped",
      "completed",
      "error"
    ]) {
      expect(html).toContain(state);
    }

    expect(html).not.toContain("React");
    expect(html).not.toContain("tailwind");
    expect(html).not.toContain("gsap");
    expect(html).not.toContain("EventSource");
    expect(html).not.toContain("WebSocket");
    expect(html).not.toContain("—");
    expect(html).not.toContain("–");
  });

  it("uses authenticated owner APIs, transcript delta sequence, CSRF controls, and safe text rendering", () => {
    const html = debatePageHtml();

    expect(html).toContain("'/owner/api/session'");
    expect(html).toContain("'/owner/api/debates'");
    expect(html).toContain("afterSequence");
    expect(html).toContain("/stop");
    expect(html).toContain("/resume");
    expect(html).toContain("'x-slnctrz-csrf':csrf");
    expect(html).toContain("navigator.clipboard.writeText");
    expect(html).toContain("textContent=");
    expect(html).not.toContain("message.content+'</");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('id="loading-state"');
    expect(html).toContain('id="empty-state"');
    expect(html).toContain('id="page-error"');
    expect(html).toContain('id="resume-action"');
    expect(html).toContain('id="stop-action"');
    expect(html).toContain('id="delete-action"');
    expect(html).toContain('id="copy-id-action"');
    expect(html).toContain(".final-summary{");
    expect(html).toContain("message.isFinal?' final-summary':''");
  });

  it("distinguishes duplicate nicknames by stable participant identity in current speaker and transcript", () => {
    const client = pageClient(debatePageHtml());
    client.renderSnapshot(
      {
        debateId: "debate-1",
        topic: "Duplicate display names",
        status: "active",
        sequence: 2,
        maxTurns: 4,
        completedTurns: 2,
        currentParticipantId: "participant-a",
        pickupDeadlineAt: null,
        responseDeadlineAt: null,
        pauseReason: null,
        participants: [
          { participantId: "participant-a", nickname: "Alpha", role: "creator" },
          { participantId: "participant-b", nickname: "Alpha", role: "joiner" }
        ],
        messages: [
          {
            sequence: 1,
            participantId: "participant-a",
            nickname: "Alpha",
            content: "Creator message",
            createdAt: "2026-09-20T10:00:00.000Z",
            isFinal: false
          },
          {
            sequence: 2,
            participantId: "participant-b",
            nickname: "Alpha",
            content: "Joiner message",
            createdAt: "2026-09-20T10:01:00.000Z",
            isFinal: false
          }
        ]
      },
      true
    );

    expect(client.element("speaker").textContent).toBe("Alpha · creator");
    expect(
      client
        .element("transcript")
        .children.map((message) => message.children[0]?.children[0]?.textContent)
    ).toEqual(["Alpha · creator", "Alpha · joiner"]);
  });

  it("sends the Owner CSRF token when Delete has no request body", async () => {
    const script = debatePageHtml().split("<script>\n")[1]?.split("\n</script>")[0];
    expect(script).toBeDefined();
    const elements = new Map<string, FakeElement>();
    const handlers = new Map<string, () => Promise<void>>();
    const calls: {
      path: string;
      method: string | undefined;
      headers: Record<string, string> | undefined;
    }[] = [];
    const element = (id: string): FakeElement => {
      let found = elements.get(id);
      if (!found) {
        found = fakeElement();
        found.addEventListener = (type, listener) => {
          if (type === "click") handlers.set(id, listener as () => Promise<void>);
        };
        elements.set(id, found);
      }
      return found;
    };
    runInNewContext(
      script?.replace(
        "boot();",
        "csrf='csrf-test';currentId='debate-1';currentSnapshot={debateId:'debate-1'};"
      ) ?? "",
      {
        document: { getElementById: element, createElement: fakeElement },
        fetch: async (
          path: string,
          options?: { method?: string; headers?: Record<string, string> }
        ) => {
          calls.push({ path, method: options?.method, headers: options?.headers });
          return { ok: true, json: async () => ({ debates: [] }) };
        },
        confirm: () => true,
        setTimeout: () => 0,
        encodeURIComponent,
        Date,
        Error,
        String,
        Number,
        Math
      }
    );

    await handlers.get("delete-action")?.();
    expect(calls.find((call) => call.method === "DELETE")).toMatchObject({
      path: "/owner/api/debates/debate-1",
      headers: { "x-slnctrz-csrf": "csrf-test" }
    });
    expect(element("page-error").textContent).toBe("");
  });

  it("publishes Owner topics for multi-agent debate and no longer disclaims SAC ownership", () => {
    const html = debatePageHtml();

    expect(html).not.toContain("not private SAC messages");
    expect(html).toContain('id="new-debate-action"');
    expect(html).toContain('id="composer" class="composer hidden"');
    expect(html).toContain('id="new-topic"');
    expect(html).toContain('id="new-participants" type="number" min="2" max="10"');
    expect(html).toContain('id="new-turns" type="number" min="3" max="64"');
    expect(html).toContain('id="create-debate-action"');
    expect(html).toContain('id="seats"');
    expect(html).toContain("maxParticipants");
    expect(html).toContain("debate.list");
    expect(html).toContain("method:'POST'");
  });

  it("offers Owner-started lobby mode while keeping legacy auto-start behavior and copy", () => {
    const html = debatePageHtml();

    expect(html).toContain('id="new-wait-for-owner" type="checkbox"');
    expect(html).toContain("Wait for Owner to start");
    expect(html).toContain('id="start-action"');
    expect(html).toContain("waitForOwner:q('new-wait-for-owner').checked===true");
    expect(html).toContain("mutateCurrent('/start')");
    expect(html).toContain("for the second participant.");
    expect(html).toContain("lobby full; waiting for the Owner to start.");
  });

  it("enables the Owner Start control only for a waiting lobby with at least two seated agents", () => {
    const client = pageClient(debatePageHtml());
    const lobby = {
      debateId: "debate-lobby",
      topic: "Lobby",
      status: "waiting",
      sequence: 0,
      maxTurns: 4,
      maxParticipants: 3,
      completedTurns: 0,
      waitForOwner: true,
      currentParticipantId: null,
      pickupDeadlineAt: null,
      responseDeadlineAt: null,
      pauseReason: null,
      participants: [
        { participantId: "p-1", nickname: "One", role: "joiner" },
        { participantId: "p-2", nickname: "Two", role: "joiner" }
      ],
      messages: []
    };

    client.renderSnapshot(lobby, true);
    expect(client.element("start-action").disabled).toBe(false);
    expect(
      client
        .element("turn-note")
        .children.map((node) => node.textContent)
        .join("")
    ).toContain("Owner to start");

    client.renderSnapshot({ ...lobby, participants: lobby.participants.slice(0, 1) }, true);
    expect(client.element("start-action").disabled).toBe(true);

    client.renderSnapshot({ ...lobby, waitForOwner: false }, true);
    expect(client.element("start-action").disabled).toBe(true);
    expect(
      client
        .element("turn-note")
        .children.map((node) => node.textContent)
        .join("")
    ).toContain("for the second participant.");
  });

  it("keeps browser refresh bounded and reconnects from the last observed sequence", () => {
    const html = debatePageHtml();
    const debateScript = html.split("<script>\n")[1]?.split("\n</script>")[0] ?? "";

    expect(html).toContain("POLL_MS=2500");
    expect(html).toContain("setTimeout(scheduleRefresh");
    expect(html).toContain("lastSequence");
    expect(html).toContain("encodeURIComponent(String(lastSequence))");
    expect(debateScript).not.toContain("setInterval(");
  });
});
