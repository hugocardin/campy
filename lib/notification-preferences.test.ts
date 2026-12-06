import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseEmailBookingUpdates } from "./notification-preferences";

describe("parseEmailBookingUpdates", () => {
  it("defaults missing / invalid to true", () => {
    assert.equal(parseEmailBookingUpdates(null), true);
    assert.equal(parseEmailBookingUpdates(undefined), true);
    assert.equal(parseEmailBookingUpdates("false"), true);
    assert.equal(parseEmailBookingUpdates(0), true);
  });

  it("reads exact booleans", () => {
    assert.equal(parseEmailBookingUpdates(false), false);
    assert.equal(parseEmailBookingUpdates(true), true);
  });
});
