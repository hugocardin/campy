import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseBookmarkIntent } from "./bookmarks";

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
