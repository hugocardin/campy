import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseBookmarkIntent, planBookmarkWrite } from "./bookmarks";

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
        authenticated: true,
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
        authenticated: true,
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
        authenticated: false,
        parkActive: true,
      }),
      { kind: "reject", reason: "unauthenticated" },
    );
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: false,
        authenticated: false,
        parkActive: false,
      }),
      { kind: "reject", reason: "unauthenticated" },
    );
  });

  it("unsaves without requiring an active park", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: false,
        authenticated: true,
        parkActive: false,
      }),
      { kind: "delete" },
    );
  });

  it("saves only when the park is active", () => {
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: true,
        authenticated: true,
        parkActive: true,
      }),
      { kind: "upsert" },
    );
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: true,
        authenticated: true,
        parkActive: false,
      }),
      { kind: "reject", reason: "park_inactive" },
    );
  });

  it("treats a second save as upsert (idempotent at the plan layer)", () => {
    // Caller uses upsert+ignoreDuplicates; plan always returns upsert when
    // intent is save + park active, whether or not a row already exists.
    assert.deepEqual(
      planBookmarkWrite({
        campgroundIdValid: true,
        intent: true,
        authenticated: true,
        parkActive: true,
      }),
      { kind: "upsert" },
    );
  });
});
