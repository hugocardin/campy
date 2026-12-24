import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatMessagesWithinLimits } from "./chat-limits";
import { PARK_OPS_ASSISTANT_MAX_USER_TEXT_CHARS } from "./limits";

function previewMessage(rowCount: number) {
  const changes = Array.from({ length: rowCount }, (_, index) => ({
    site_id: "11111111-1111-4111-8111-111111111111",
    site_name: `Site ${index + 1}`,
    old_price_per_night_base: 40,
    new_price_per_night_base: 45,
    old_pricing_rules: {},
    new_pricing_rules: {},
  }));
  return {
    id: "assistant-preview",
    role: "assistant",
    parts: [
      {
        type: "tool-preview_pricing_changes",
        state: "output-available",
        input: { rows: changes.map((change) => ({ site_id: change.site_id })) },
        output: {
          ok: true,
          kind: "pricing",
          rows: changes,
          preview: { ok: true, changes, invalid: [], conflicts: [] },
        },
      },
    ],
  };
}

describe("owner assistant chat limits", () => {
  it("keeps a tight cap on owner text", () => {
    const text = "a".repeat(PARK_OPS_ASSISTANT_MAX_USER_TEXT_CHARS);
    assert.equal(
      chatMessagesWithinLimits([
        { id: "u1", role: "user", parts: [{ type: "text", text }] },
      ]),
      true,
    );
    assert.equal(
      chatMessagesWithinLimits([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: `${text}b` }],
        },
      ]),
      false,
    );
  });

  it("accepts a follow-up after a multi-row preview tool result", () => {
    const preview = previewMessage(40);
    assert.ok(JSON.stringify(preview).length > 8_000);
    assert.equal(
      chatMessagesWithinLimits([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "Raise the nightly price." }],
        },
        preview,
        {
          id: "u2",
          role: "user",
          parts: [{ type: "text", text: "Show the same preview again." }],
        },
      ]),
      true,
    );
  });
});
