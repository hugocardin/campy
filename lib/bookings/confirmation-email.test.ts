import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBookingConfirmationInvokeBody,
  isSendableGuestEmail,
  normalizeBookingConfirmationLocale,
} from "./confirmation-email";

describe("normalizeBookingConfirmationLocale", () => {
  it("keeps en-CA / fr-CA", () => {
    assert.equal(normalizeBookingConfirmationLocale("en-CA"), "en-CA");
    assert.equal(normalizeBookingConfirmationLocale("fr-CA"), "fr-CA");
  });

  it("defaults unknown to en-CA", () => {
    assert.equal(normalizeBookingConfirmationLocale(undefined), "en-CA");
    assert.equal(normalizeBookingConfirmationLocale("es"), "en-CA");
  });
});

describe("buildBookingConfirmationInvokeBody", () => {
  it("shapes booking_id + locale for the Edge Function", () => {
    assert.deepEqual(
      buildBookingConfirmationInvokeBody({
        bookingId: "11111111-1111-4111-8111-111111111111",
        locale: "fr-CA",
      }),
      {
        booking_id: "11111111-1111-4111-8111-111111111111",
        locale: "fr-CA",
      },
    );
  });
});

describe("isSendableGuestEmail", () => {
  it("accepts normal emails", () => {
    assert.equal(isSendableGuestEmail("guest@example.com"), true);
  });

  it("rejects tombstones and junk", () => {
    assert.equal(isSendableGuestEmail(null), false);
    assert.equal(isSendableGuestEmail(""), false);
    assert.equal(
      isSendableGuestEmail("deleted-x@anonymized.invalid"),
      false,
    );
    assert.equal(isSendableGuestEmail("id@no-email.invalid"), false);
  });
});
