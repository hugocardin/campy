import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guestAssistantSessionGate } from "./session-gate";

describe("guest assistant session gate", () => {
  it("refuses signed-out callers", () => {
    assert.deepEqual(
      guestAssistantSessionGate({ userId: null, profileLive: "missing" }),
      { ok: false, status: 403, code: "unauthenticated" },
    );
  });

  it("fails closed for deleted or unread profiles", () => {
    assert.deepEqual(
      guestAssistantSessionGate({
        userId: "11111111-1111-4111-8111-111111111111",
        profileLive: "deleted",
      }),
      { ok: false, status: 403, code: "forbidden" },
    );
    assert.deepEqual(
      guestAssistantSessionGate({
        userId: "11111111-1111-4111-8111-111111111111",
        profileLive: "error",
      }),
      { ok: false, status: 403, code: "forbidden" },
    );
  });

  it("allows a live signed-in guest", () => {
    assert.deepEqual(
      guestAssistantSessionGate({
        userId: "11111111-1111-4111-8111-111111111111",
        profileLive: "live",
      }),
      { ok: true },
    );
  });
});
