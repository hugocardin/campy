import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isMissingProfilesColumn,
  parseEmailBookingUpdates,
  parseEmailOnNewMessage,
} from "./notification-preferences";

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

describe("parseEmailOnNewMessage", () => {
  it("defaults missing / invalid to true", () => {
    assert.equal(parseEmailOnNewMessage(null), true);
    assert.equal(parseEmailOnNewMessage(undefined), true);
    assert.equal(parseEmailOnNewMessage("false"), true);
    assert.equal(parseEmailOnNewMessage(0), true);
  });

  it("reads exact booleans", () => {
    assert.equal(parseEmailOnNewMessage(false), false);
    assert.equal(parseEmailOnNewMessage(true), true);
  });
});

describe("isMissingProfilesColumn", () => {
  it("detects a missing email_on_new_message column", () => {
    assert.equal(
      isMissingProfilesColumn(
        {
          code: "PGRST204",
          message:
            "Could not find the 'email_on_new_message' column of 'profiles' in the schema cache",
        },
        "email_on_new_message",
      ),
      true,
    );
    assert.equal(
      isMissingProfilesColumn(
        {
          code: "42703",
          message: "column profiles.email_on_new_message does not exist",
        },
        "email_on_new_message",
      ),
      true,
    );
  });

  it("ignores unrelated errors", () => {
    assert.equal(
      isMissingProfilesColumn(
        { code: "42501", message: "permission denied" },
        "email_on_new_message",
      ),
      false,
    );
  });
});
