import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildArrivalsDigestEmail,
  buildOwnerBookingNotificationEmail,
} from "../../supabase/functions/send-park-ops-email/email";
import {
  calendarDateInTimeZone,
  groupArrivalsByPark,
  isCalendarDate,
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
    ownerId: "owner-1",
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
    assert.equal(resolveParkOpsEmailLocale({ locale: "es" }), "es");
    assert.equal(resolveParkOpsEmailLocale({ locale: "es-MX" }), "es");
    assert.equal(resolveParkOpsEmailLocale({ locale: "de" }), "en");
    assert.equal(resolveParkOpsEmailLocale({ locale: "fr-CA" }), "fr");
    assert.equal(
      resolveParkOpsEmailLocale({ preferred_locale: "en" }),
      "en",
    );
    assert.equal(resolveParkOpsEmailLocale({ locale: "en" }, "fr"), "fr");
    assert.equal(resolveParkOpsEmailLocale(null, "es"), "es");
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
    assert.equal(groups[0]?.ownerId, "owner-1");
    assert.equal(groups[1]?.campgroundId, "park-b");
    assert.deepEqual(groupArrivalsByPark([]), []);
  });

  it("sorts each park's arrivals by site name then booking id", () => {
    const groups = groupArrivalsByPark([
      arrival({
        bookingId: "b2",
        campgroundId: "park-a",
        siteName: "AL-2",
      }),
      arrival({
        bookingId: "b1",
        campgroundId: "park-a",
        siteName: "AL-1",
      }),
      arrival({
        bookingId: "b0",
        campgroundId: "park-a",
        siteName: "AL-1",
      }),
    ]);
    assert.deepEqual(
      groups[0]?.arrivals.map((row) => row.bookingId),
      ["b0", "b1", "b2"],
    );
  });

  it("accepts only real calendar dates", () => {
    assert.equal(isCalendarDate("2026-12-23"), true);
    assert.equal(isCalendarDate("2026-02-31"), false);
    assert.equal(isCalendarDate("2026/12/24"), false);
    assert.equal(isCalendarDate("2026-13-01"), false);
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
  it("renders owner confirmation in en, fr, and es", () => {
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

    const frPets = buildOwnerBookingNotificationEmail({
      locale: "fr",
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
      childAges: [],
      petCount: 2,
      guestCount: 2,
    });
    assert.match(frPets.text, /2 animaux/);
    assert.doesNotMatch(frPets.text, /animalaux/);

    const es = buildOwnerBookingNotificationEmail({
      locale: "es",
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
    assert.match(es.subject, /Nueva reserva confirmada/);
    assert.match(es.text, /Hola Pat/);
    assert.match(es.text, /2 adultos/);
    assert.match(es.text, /23 de diciembre de 2026/);
    assert.match(es.text, /CAD\s*80/);
  });

  it("renders the arrivals digest in en, fr, and es", () => {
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

    const es = buildArrivalsDigestEmail({
      locale: "es",
      recipientName: null,
      parkName: "Alice Lake",
      digestDate: "2026-12-23",
      arrivals: rows,
    });
    assert.match(es.subject, /Llegadas del/);
    assert.match(es.text, /Hola,/);
  });
});
