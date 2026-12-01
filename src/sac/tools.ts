import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  SAC_AGENT_ID,
  SAC_CLIENT_MESSAGE_ID,
  SAC_MAX_CONTENT,
  SAC_MAX_PAGE,
  SAC_MAX_WAIT_MS,
  SacError,
  type SacStore
} from "./store.js";

import { SAC_TOOL_NAMES } from "./tool-names.js";

const agentId = z.string().regex(SAC_AGENT_ID);
const limit = z.number().int().min(1).max(SAC_MAX_PAGE).default(SAC_MAX_PAGE);
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

async function result(body: () => Record<string, unknown> | Promise<Record<string, unknown>>) {
  try {
    const data = await body();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(data) }],
      structuredContent: data
    };
  } catch (error) {
    if (!(error instanceof SacError)) throw error;
    return { isError: true, content: [{ type: "text" as const, text: error.message }] };
  }
}

export function registerSacTools(
  register: McpServer["registerTool"],
  store: SacStore,
  connectionId: string
) {
  register(
    SAC_TOOL_NAMES.register,
    {
      description: "Register one immutable chat agent ID for your authenticated connection.",
      inputSchema: z
        .object({ agentId, displayName: z.string().trim().min(1).max(64).optional() })
        .strict()
    },
    (args) =>
      result(() => ({
        agent: store.register(connectionId, args.agentId, args.displayName ?? args.agentId)
      }))
  );

  register(
    SAC_TOOL_NAMES.listAgents,
    {
      description:
        "List registered chat agent IDs and display names, not mailboxes or credentials.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z.object({ afterAgentId: agentId.optional(), limit }).strict()
    },
    (args) =>
      result(() => {
        const agents = store.listAgents(args.afterAgentId ?? "", args.limit);
        return { agents, nextAgentId: agents.at(-1)?.agentId ?? null };
      })
  );

  register(
    SAC_TOOL_NAMES.send,
    {
      description:
        "Send one durable message as the registered sender. Reuse clientMessageId only to retry the same content and recipient.",
      inputSchema: z
        .object({
          toAgentId: agentId,
          clientMessageId: z.string().regex(SAC_CLIENT_MESSAGE_ID),
          content: z.string().min(1).max(SAC_MAX_CONTENT)
        })
        .strict()
    },
    (args) =>
      result(() => store.send(connectionId, args.toAgentId, args.clientMessageId, args.content))
  );

  register(
    SAC_TOOL_NAMES.read,
    {
      description:
        "Read your unacknowledged inbox or sent outbox. Start inbox polling from zero to redeliver outstanding messages. Inbox wait is optional and bounded to 20 seconds.",
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: z
        .object({
          box: z.enum(["inbox", "outbox"]).default("inbox"),
          afterSequence: sequence.default(0),
          limit,
          waitMs: z.number().int().min(0).max(SAC_MAX_WAIT_MS).default(0)
        })
        .strict()
    },
    (args, context) =>
      result(() =>
        store.read(
          connectionId,
          args.box,
          args.afterSequence,
          args.limit,
          args.waitMs,
          context.http?.req?.signal
        )
      )
  );

  register(
    SAC_TOOL_NAMES.ack,
    {
      description:
        "Acknowledge a message addressed to your registered agent after processing it. Retry is safe while the record exists.",
      annotations: { idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({ sequence: sequence.min(1) }).strict()
    },
    (args) => result(() => store.ack(connectionId, args.sequence))
  );
}
