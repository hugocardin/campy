import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBookingConfirmationInvokeBody,
  normalizeBookingConfirmationLocale,
} from "./confirmation-email";

describe("normalizeBookingConfirmationLocale", () => {
  it("keeps en / fr / es", () => {
    assert.equal(normalizeBookingConfirmationLocale("en"), "en");
    assert.equal(normalizeBookingConfirmationLocale("fr"), "fr");
    assert.equal(normalizeBookingConfirmationLocale("es"), "es");
  });

  it("defaults unknown to en", () => {
    assert.equal(normalizeBookingConfirmationLocale(undefined), "en");
    assert.equal(normalizeBookingConfirmationLocale("de"), "en");
  });
});

describe("buildBookingConfirmationInvokeBody", () => {
  it("shapes booking_id + locale for the Edge Function", () => {
    assert.deepEqual(
      buildBookingConfirmationInvokeBody({
        bookingId: "11111111-1111-4111-8111-111111111111",
        locale: "fr",
      }),
      {
        booking_id: "11111111-1111-4111-8111-111111111111",
        locale: "fr",
      },
    );
  });

  it("omits locale when unknown so the function does not stamp a guess", () => {
    assert.deepEqual(
      buildBookingConfirmationInvokeBody({
        bookingId: "11111111-1111-4111-8111-111111111111",
        locale: null,
      }),
      {
        booking_id: "11111111-1111-4111-8111-111111111111",
      },
    );
  });
});
