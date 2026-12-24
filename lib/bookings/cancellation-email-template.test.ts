import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBookingCancellationEmail,
  resolveCancellationEmailLocale,
} from "../../supabase/functions/send-booking-cancellation/email";

const base = {
  guestName: "Ada",
  parkName: "Pine Ridge",
  siteName: "A1",
  locationLine: "Squamish, BC",
  checkIn: "2027-07-01",
  lastNight: "2027-07-03",
  checkOut: "2027-07-04",
  nights: 3,
  stayType: "nightly" as const,
  reason: "Site closed for repairs",
  bookingId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};

describe("booking cancellation email template", () => {
  it("renders en, fr, and es with the park reason", () => {
    const en = buildBookingCancellationEmail({ ...base, locale: "en" });
    const fr = buildBookingCancellationEmail({ ...base, locale: "fr" });
    const es = buildBookingCancellationEmail({ ...base, locale: "es" });
    assert.match(en.subject, /cancelled/i);
    assert.match(fr.subject, /annulée/i);
    assert.match(es.subject, /cancelada/i);
    assert.match(en.text, /Site closed for repairs/);
    assert.match(fr.text, /Site closed for repairs/);
    assert.match(es.text, /Site closed for repairs/);
    assert.match(en.html, /Pine Ridge/);
  });

  it("falls unknown locales back to en", () => {
    assert.equal(resolveCancellationEmailLocale("de"), "en");
    assert.equal(resolveCancellationEmailLocale("fr"), "fr");
  });
});
