import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildArrivalsDigestEmail,
  buildOwnerBookingNotificationEmail,
} from "../../supabase/functions/send-park-ops-email/email";
import {
  calendarDateInTimeZone,
  groupArrivalsByPark,
  resolveParkOpsEmailLocale,
  selectParkOpsRecipients,
  type ParkOpsArrivalRow,
  type ParkOpsRecipientSource,
} from "../../supabase/functions/send-park-ops-email/notify";

function source(
  overrides: Partial<ParkOpsRecipientSource> & { id: string },
): ParkOpsRecipientSource {
  return {
    email: `${overrides.id}@example.test`,
    fullName: "Pat",
    deletedAt: null,
    notificationPreferences: {},
    roleCode: "admin",
    ...overrides,
  };
}

function arrival(
  overrides: Partial<ParkOpsArrivalRow> & {
    bookingId: string;
    campgroundId: string;
  },
): ParkOpsArrivalRow {
  return {
    parkName: "Alice Lake",
    siteName: "AL-1",
    checkIn: "2026-12-23",
    checkOut: "2026-12-25",
    nights: 2,
    guestName: "Ada",
    guestEmail: "ada@example.test",
    guestDeleted: false,
    adultCount: 2,
    childAges: [8],
    petCount: 1,
    guestCount: 3,
    ...overrides,
  };
}

describe("park-ops notification recipients", () => {
  it("includes the park owner and campground admins, deduped", () => {
    const recipients = selectParkOpsRecipients({
      owner: source({
        id: "owner-1",
        email: "owner@example.test",
        roleCode: "owner",
        notificationPreferences: { locale: "fr" },
      }),
      admins: [
        source({
          id: "admin-1",
          email: "admin@example.test",
          roleCode: "admin",
          notificationPreferences: { email_locale: "en-CA" },
        }),
        source({
          id: "owner-1",
          email: "owner@example.test",
          roleCode: "platform_admin",
        }),
        source({
          id: "guest-1",
          email: "guest@example.test",
          roleCode: "user",
        }),
      ],
    });
    assert.deepEqual(
      recipients.map((r) => ({ id: r.id, locale: r.locale })),
      [
        { id: "owner-1", locale: "fr" },
        { id: "admin-1", locale: "en" },
      ],
    );
  });

  it("skips deleted profiles and unsendable emails", () => {
    const recipients = selectParkOpsRecipients({
      owner: source({
        id: "owner-1",
        email: "gone@deleted.invalid",
        roleCode: "owner",
      }),
      admins: [
        source({
          id: "admin-1",
          deletedAt: "2026-01-01T00:00:00Z",
          roleCode: "admin",
        }),
        source({
          id: "admin-2",
          email: "ok@example.test",
          roleCode: "platform_admin",
        }),
      ],
    });
    assert.deepEqual(
      recipients.map((r) => r.id),
      ["admin-2"],
    );
  });

  it("defaults locale to en when preference is missing or unknown", () => {
    assert.equal(resolveParkOpsEmailLocale(null), "en");
    assert.equal(resolveParkOpsEmailLocale({}), "en");
    assert.equal(resolveParkOpsEmailLocale({ locale: "es" }), "en");
    assert.equal(resolveParkOpsEmailLocale({ locale: "fr-CA" }), "fr");
    assert.equal(
      resolveParkOpsEmailLocale({ preferred_locale: "en" }),
      "en",
    );
  });
});

describe("park-ops arrivals grouping", () => {
  it("skips parks with zero arrivals and groups the rest", () => {
    const groups = groupArrivalsByPark([
      arrival({ bookingId: "b1", campgroundId: "park-a" }),
      arrival({
        bookingId: "b2",
        campgroundId: "park-b",
        parkName: "Other Park",
      }),
      arrival({ bookingId: "b3", campgroundId: "park-a", siteName: "AL-2" }),
    ]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.arrivals.length, 2);
    assert.equal(groups[1]?.campgroundId, "park-b");
    assert.deepEqual(groupArrivalsByPark([]), []);
  });

  it("formats the operator calendar date in America/Toronto", () => {
    // 2026-12-24 04:30 UTC is still 2026-12-23 evening in Toronto (UTC-5).
    const date = calendarDateInTimeZone(
      "America/Toronto",
      new Date("2026-12-24T04:30:00Z"),
    );
    assert.equal(date, "2026-12-23");
  });
});

describe("park-ops email templates", () => {
  it("renders owner confirmation in en and fr", () => {
    const en = buildOwnerBookingNotificationEmail({
      locale: "en",
      recipientName: "Pat",
      parkName: "Alice Lake",
      siteName: "AL-1",
      guestName: "Ada",
      guestEmail: "ada@example.test",
      checkIn: "2026-12-23",
      checkOut: "2026-12-25",
      nights: 2,
      totalPrice: 80,
      currency: "CAD",
      bookingId: "booking-1",
      adultCount: 2,
      childAges: [8],
      petCount: 1,
      guestCount: 3,
    });
    assert.match(en.subject, /New confirmed booking/);
    assert.match(en.text, /Hi Pat/);
    assert.match(en.text, /Ada/);
    assert.match(en.html, /Alice Lake/);

    const fr = buildOwnerBookingNotificationEmail({
      locale: "fr",
      recipientName: "Pat",
      parkName: "Alice Lake",
      siteName: "AL-1",
      guestName: null,
      guestEmail: null,
      checkIn: "2026-12-23",
      checkOut: "2026-12-25",
      nights: 2,
      totalPrice: 80,
      currency: "CAD",
      bookingId: "booking-1",
      adultCount: 2,
      childAges: [8],
      petCount: 0,
      guestCount: 3,
    });
    assert.match(fr.subject, /Nouvelle réservation confirmée/);
    assert.match(fr.text, /Bonjour Pat/);
    assert.match(fr.text, /compte supprimé/);
  });

  it("renders the arrivals digest in en and fr", () => {
    const rows = [arrival({ bookingId: "b1", campgroundId: "park-a" })];
    const en = buildArrivalsDigestEmail({
      locale: "en",
      recipientName: "Pat",
      parkName: "Alice Lake",
      digestDate: "2026-12-23",
      arrivals: rows,
    });
    assert.match(en.subject, /Arrivals for/);
    assert.match(en.text, /AL-1/);

    const fr = buildArrivalsDigestEmail({
      locale: "fr",
      recipientName: null,
      parkName: "Alice Lake",
      digestDate: "2026-12-23",
      arrivals: rows,
    });
    assert.match(fr.subject, /Arrivées du/);
    assert.match(fr.text, /Bonjour,/);
  });
});
