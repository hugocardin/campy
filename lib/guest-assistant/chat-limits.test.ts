import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatMessagesWithinLimits } from "./chat-limits";
import { GUEST_ASSISTANT_MAX_USER_TEXT_CHARS } from "./limits";

describe("guest assistant chat limits", () => {
  it("keeps a tight cap on guest text", () => {
    const text = "a".repeat(GUEST_ASSISTANT_MAX_USER_TEXT_CHARS);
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

  it("rejects empty history", () => {
    assert.equal(chatMessagesWithinLimits([]), false);
  });
});
