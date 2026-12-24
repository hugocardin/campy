import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isAssistantJsonObject } from "./json-body";

describe("owner assistant JSON body", () => {
  it("accepts a plain object and rejects null, arrays, and primitives", () => {
    assert.equal(isAssistantJsonObject({ campgroundId: "id" }), true);
    assert.equal(isAssistantJsonObject(null), false);
    assert.equal(isAssistantJsonObject([]), false);
    assert.equal(isAssistantJsonObject("campground"), false);
    assert.equal(isAssistantJsonObject(1), false);
    assert.equal(isAssistantJsonObject(true), false);
  });
});
