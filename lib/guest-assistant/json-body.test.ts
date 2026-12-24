import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isGuestAssistantJsonObject } from "./json-body";

describe("guest assistant JSON body", () => {
  it("accepts a plain object and rejects null, arrays, and primitives", () => {
    assert.equal(isGuestAssistantJsonObject({ locale: "en" }), true);
    assert.equal(isGuestAssistantJsonObject(null), false);
    assert.equal(isGuestAssistantJsonObject([]), false);
    assert.equal(isGuestAssistantJsonObject("chat"), false);
  });
});
