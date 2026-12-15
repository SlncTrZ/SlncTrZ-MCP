import { expect, it } from "vitest";
import { exposedToolName } from "../../src/kernel/tool-identity.js";

it.each(["underscore", "double-underscore"] as const)(
  "%s stays stable, unique and within Gemini's budget",
  (profile) => {
    const sep = profile === "underscore" ? "_" : "__";
    expect(exposedToolName("core.ping", profile)).toBe(`core${sep}ping`);
    expect(exposedToolName("cyberbrain.knowledge_store", profile)).toBe(
      `cyberbrain${sep}knowledge_store`
    );
    const long = `provider.${"a".repeat(100)}`;
    const ids = [
      long + "a",
      long + "b",
      "x.y.z",
      "x.y__z",
      "x.y-z",
      "x.y_z",
      "x-y.z",
      "x_y.z",
      "x.工具"
    ];
    const names = ids.map((id) => exposedToolName(id, profile));
    expect(new Set(names).size).toBe(ids.length);
    for (const name of names) expect(`mcp_slnctrz_${name}`).toMatch(/^[A-Za-z0-9_]{1,64}$/u);
    expect(ids.reverse().map((id) => exposedToolName(id, profile))).toEqual(names.reverse());
    expect(exposedToolName(long, "canonical")).toBe(long);
  }
);
