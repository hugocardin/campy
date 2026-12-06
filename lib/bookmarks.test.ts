import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseBookmarkIntent, planBookmarkWrite } from "./bookmarks";

const USER = "11111111-1111-4111-8111-111111111111";

describe("parseBookmarkIntent", () => {
  it("accepts exact booleans only", () => {
    assert.equal(parseBookmarkIntent(true), true);
    assert.equal(parseBookmarkIntent(false), false);
    assert.equal(parseBookmarkIntent(null), null);
    assert.equal(parseBookmarkIntent(undefined), null);
    assert.equal(parseBookmarkIntent("true"), null);
    assert.equal(parseBookmarkIntent(1), null);
  });
});

describe("planBookmarkWrite", () => {
  it("rejects invalid id before anything else", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: false,
        intent: true,
        userId: USER,
        parkActive: true,
      }),
      { kind: "reject", reason: "invalid_id" },
    );
  });

  it("rejects non-boolean intent", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: null,
        userId: USER,
        parkActive: true,
      }),
      { kind: "reject", reason: "invalid_intent" },
    );
  });

  it("rejects unauthenticated guests", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: true,
        userId: null,
        parkActive: true,
      }),
      { kind: "reject", reason: "unauthenticated" },
    );
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: false,
        userId: null,
        parkActive: false,
      }),
      { kind: "reject", reason: "unauthenticated" },
    );
  });

  it("unsaves without requiring an active park and carries userId", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: false,
        userId: USER,
        parkActive: false,
      }),
      { kind: "delete", userId: USER },
    );
  });

  it("saves only when the park is active and carries userId", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: true,
        userId: USER,
        parkActive: true,
      }),
      { kind: "upsert", userId: USER },
    );
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: true,
        userId: USER,
        parkActive: false,
      }),
      { kind: "reject", reason: "park_inactive" },
    );
  });
});
