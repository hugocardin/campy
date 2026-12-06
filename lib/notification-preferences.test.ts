import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  mergeEmailBookingUpdatesPref,
  parseEmailBookingUpdatesPref,
  toNotificationPreferences,
} from "./notification-preferences";

describe("notification-preferences", () => {
  it("defaults missing email_booking_updates to true", () => {
    assert.equal(parseEmailBookingUpdatesPref(null), true);
    assert.equal(parseEmailBookingUpdatesPref({}), true);
    assert.equal(parseEmailBookingUpdatesPref("x"), true);
    assert.deepEqual(toNotificationPreferences(undefined), {
      email_booking_updates: true,
    });
  });

  it("reads explicit boolean", () => {
    assert.equal(
      parseEmailBookingUpdatesPref({ email_booking_updates: false }),
      false,
    );
    assert.equal(
      parseEmailBookingUpdatesPref({ email_booking_updates: true }),
      true,
    );
  });

  it("merges without dropping unknown keys", () => {
    assert.deepEqual(
      mergeEmailBookingUpdatesPref({ other: 1, email_booking_updates: true }, false),
      { other: 1, email_booking_updates: false },
    );
    assert.deepEqual(mergeEmailBookingUpdatesPref(null, true), {
      email_booking_updates: true,
    });
  });
});
