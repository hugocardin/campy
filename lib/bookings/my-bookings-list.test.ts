import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  bookStayQueryFromMyBooking,
  classifyMyBooking,
  displayStatusForMyBooking,
  groupMyBookings,
  isLivePendingHold,
  parseMyBookingListRow,
  partyPeopleCount,
  type MyBookingListItem,
} from "./my-bookings-list";

const BOOKING_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SITE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARK_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = Date.parse("2030-06-15T12:00:00.000Z");
const TODAY = "2030-06-15";

function item(
  overrides: Partial<MyBookingListItem> = {},
): MyBookingListItem {
  return {
    id: BOOKING_ID,
    siteId: SITE_ID,
    campgroundId: PARK_ID,
    campgroundName: "Pine Ridge",
    campgroundPublic: true,
    siteName: "A1",
    currency: "CAD",
    checkIn: "2030-07-01",
    checkOut: "2030-07-04",
    nights: 3,
    totalPrice: 180,
    status: "confirmed",
    holdExpiresAt: null,
    guestCount: 2,
    adultCount: 2,
    childAges: [],
    petCount: 0,
    petFeeTotal: null,
    stayType: "nightly",
    seasonId: null,
    createdAt: "2030-06-01T00:00:00.000Z",
    parkTimezone: "America/Toronto",
    cancellation: null,
    paymentMode: "online",
    depositAmount: 0,
    amountDueAtPark: 0,
    paidAtParkAt: null,
    depositRefundDue: false,
    ...overrides,
  };
}

describe("parseMyBookingListRow", () => {
  const baseRow = {
    id: BOOKING_ID,
    site_id: SITE_ID,
    check_in: "2030-07-01",
    check_out: "2030-07-04",
    nights: 3,
    total_price: "180.50",
    hold_expires_at: null,
    guest_count: 3,
    adult_count: 2,
    child_ages: [7],
    pet_count: 1,
    pet_fee_snapshot: { pet_fee_amount: 10, pet_fee_mode: "per_stay", pet_fee_total: 10 },
    created_at: "2030-06-01T00:00:00.000Z",
    booking_statuses: { name: "confirmed" },
    sites: { id: SITE_ID, name: "A1", campground_id: PARK_ID },
  };

  it("parses guest columns, party snapshot, and embeds", () => {
    const parsed = parseMyBookingListRow(baseRow);
    assert.ok(parsed);
    assert.equal(parsed.id, BOOKING_ID);
    assert.equal(parsed.totalPrice, 180.5);
    assert.equal(parsed.status, "confirmed");
    assert.equal(parsed.siteName, "A1");
    assert.equal(parsed.campgroundId, PARK_ID);
    assert.deepEqual(parsed.childAges, [7]);
    assert.equal(parsed.petFeeTotal, 10);
    assert.equal(parsed.stayType, "nightly");
    assert.equal(parsed.seasonId, null);
  });

  it("keeps a seasonal stay type and season id", () => {
    const seasonId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const parsed = parseMyBookingListRow({
      ...baseRow,
      stay_type: "seasonal",
      season_id: seasonId,
    });
    assert.ok(parsed);
    assert.equal(parsed.stayType, "seasonal");
    assert.equal(parsed.seasonId, seasonId);
    assert.deepEqual(bookStayQueryFromMyBooking(parsed), {
      checkIn: "2030-07-01",
      lastNight: "2030-07-03",
      guests: 3,
      adults: 2,
      childAges: [7],
      pets: 1,
      stayType: "seasonal",
      seasonId,
    });
  });

  it("keeps the booking when the site embed is hidden", () => {
    const parsed = parseMyBookingListRow({ ...baseRow, sites: null });
    assert.ok(parsed);
    assert.equal(parsed.siteName, null);
    assert.equal(parsed.campgroundId, null);
  });

  it("rejects rows without a known status name", () => {
    assert.equal(
      parseMyBookingListRow({ ...baseRow, booking_statuses: { name: "nope" } }),
      undefined,
    );
  });

  it("rejects a checkout that is not after check-in", () => {
    assert.equal(
      parseMyBookingListRow({ ...baseRow, check_out: "2030-07-01" }),
      undefined,
    );
    assert.equal(
      parseMyBookingListRow({ ...baseRow, check_out: "2030-06-30" }),
      undefined,
    );
  });
});

describe("classifyMyBooking", () => {
  it("puts a live pending hold in the hold group", () => {
    const booking = item({
      status: "pending",
      holdExpiresAt: "2030-06-15T12:20:00.000Z",
    });
    assert.equal(isLivePendingHold(booking, NOW), true);
    assert.equal(classifyMyBooking(booking, NOW, TODAY), "hold");
    assert.equal(displayStatusForMyBooking(booking, NOW, TODAY), "pending");
  });

  it("treats a pending row past its TTL as expired history", () => {
    const booking = item({
      status: "pending",
      holdExpiresAt: "2030-06-15T11:00:00.000Z",
    });
    assert.equal(classifyMyBooking(booking, NOW, TODAY), "history");
    assert.equal(displayStatusForMyBooking(booking, NOW, TODAY), "expired");
  });

  it("keeps confirmed stays upcoming through checkout day", () => {
    const booking = item({
      status: "confirmed",
      checkIn: "2030-06-12",
      checkOut: "2030-06-15",
    });
    assert.equal(classifyMyBooking(booking, NOW, TODAY), "upcoming");
    assert.equal(displayStatusForMyBooking(booking, NOW, TODAY), "confirmed");
  });

  it("keeps a checkout-day stay upcoming after UTC midnight", () => {
    const booking = item({
      status: "confirmed",
      checkIn: "2030-06-12",
      checkOut: "2030-06-14",
    });
    assert.equal(classifyMyBooking(booking, NOW, TODAY), "upcoming");
    assert.equal(displayStatusForMyBooking(booking, NOW, TODAY), "confirmed");
  });

  it("puts confirmed stays in history once checkout is before the UTC floor", () => {
    const booking = item({
      status: "confirmed",
      checkIn: "2030-06-01",
      checkOut: "2030-06-13",
    });
    assert.equal(classifyMyBooking(booking, NOW, TODAY), "history");
    assert.equal(displayStatusForMyBooking(booking, NOW, TODAY), "past");
  });

  it("puts cancelled and refunded rows in history", () => {
    assert.equal(
      classifyMyBooking(item({ status: "cancelled" }), NOW, TODAY),
      "history",
    );
    assert.equal(
      displayStatusForMyBooking(item({ status: "refunded" }), NOW, TODAY),
      "refunded",
    );
  });
});

describe("groupMyBookings", () => {
  it("sorts upcoming soonest first and history newest first", () => {
    const grouped = groupMyBookings(
      [
        item({
          id: "11111111-1111-4111-8111-111111111111",
          checkIn: "2030-08-01",
          checkOut: "2030-08-03",
        }),
        item({
          id: "22222222-2222-4222-8222-222222222222",
          checkIn: "2030-07-01",
          checkOut: "2030-07-03",
        }),
        item({
          id: "33333333-3333-4333-8333-333333333333",
          status: "cancelled",
          checkIn: "2030-05-01",
          checkOut: "2030-05-03",
        }),
        item({
          id: "44444444-4444-4444-8444-444444444444",
          status: "cancelled",
          checkIn: "2030-04-01",
          checkOut: "2030-04-03",
        }),
        item({
          id: "55555555-5555-4555-8555-555555555555",
          status: "pending",
          holdExpiresAt: "2030-06-15T12:05:00.000Z",
        }),
      ],
      NOW,
      TODAY,
    );

    assert.deepEqual(
      grouped.upcoming.map((row) => row.checkIn),
      ["2030-07-01", "2030-08-01"],
    );
    assert.equal(grouped.hold.length, 1);
    assert.deepEqual(
      grouped.history.map((row) => row.checkIn),
      ["2030-05-01", "2030-04-01"],
    );
  });

  it("orders holds by parsed expiry even when timestamp suffixes differ", () => {
    const grouped = groupMyBookings(
      [
        item({
          id: "55555555-5555-4555-8555-555555555555",
          status: "pending",
          holdExpiresAt: "2030-06-15T12:05:00Z",
        }),
        item({
          id: "66666666-6666-4666-8666-666666666666",
          status: "pending",
          holdExpiresAt: "2030-06-15T12:05:00.500Z",
        }),
      ],
      NOW,
      TODAY,
    );
    assert.deepEqual(
      grouped.hold.map((row) => row.holdExpiresAt),
      ["2030-06-15T12:05:00Z", "2030-06-15T12:05:00.500Z"],
    );
  });
});

describe("bookStayQueryFromMyBooking", () => {
  it("restores stay nights, party, and pets for checkout", () => {
    assert.deepEqual(
      bookStayQueryFromMyBooking(
        item({
          guestCount: 3,
          adultCount: 2,
          childAges: [4, 9],
          petCount: 1,
        }),
      ),
      {
        checkIn: "2030-07-01",
        lastNight: "2030-07-03",
        guests: 4,
        adults: 2,
        childAges: [4, 9],
        pets: 1,
      },
    );
  });
});

describe("partyPeopleCount", () => {
  it("prefers adults plus child ages over guest_count", () => {
    assert.equal(
      partyPeopleCount(item({ guestCount: 9, adultCount: 2, childAges: [7] })),
      3,
    );
    assert.equal(
      partyPeopleCount(item({ guestCount: 4, adultCount: null, childAges: null })),
      4,
    );
  });
});
