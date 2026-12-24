import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  badgeStatusForParkOpsBooking,
  childFeeTotalFromSnapshots,
  classifyParkOpsBooking,
  displayStatusForParkOpsBooking,
  filterParkOpsArrivals,
  groupParkOpsBookings,
  isMissingParkOpsListRpc,
  isParkOpsArrivalInWeek,
  isParkOpsArrivalOnDate,
  parkOpsTodayIsoDate,
  parkOpsWeekEndIsoDate,
  parkOpsWeekStartIsoDate,
  parseParkOpsBookingRow,
  resolveParkOpsBookingFilters,
  type ParkOpsBookingListItem,
} from "./park-ops-bookings";

const bookingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const siteId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function item(
  overrides: Partial<ParkOpsBookingListItem> = {},
): ParkOpsBookingListItem {
  return {
    id: bookingId,
    userId,
    siteId,
    siteName: "A1",
    checkIn: "2026-12-23",
    checkOut: "2026-12-25",
    nights: 2,
    totalPrice: 80,
    status: "confirmed",
    stayType: "nightly",
    holdExpiresAt: null,
    guestCount: 2,
    adultCount: 2,
    childAges: [],
    petCount: 0,
    petFeeTotal: 0,
    childFeeTotal: 0,
    createdAt: "2026-12-20T12:00:00Z",
    guestFullName: "Ada Guest",
    guestEmail: "ada@example.com",
    guestDeleted: false,
    cancellation: null,
    paymentMode: "online",
    depositAmount: 0,
    amountDueAtPark: 0,
    paidAtParkAt: null,
    depositRefundDue: false,
    ...overrides,
  };
}

describe("parkOpsTodayIsoDate / week bounds", () => {
  it("uses the park timezone calendar date", () => {
    assert.equal(
      parkOpsTodayIsoDate(
        "America/Toronto",
        new Date("2026-12-23T04:30:00Z"),
      ),
      "2026-12-22",
    );
  });

  it("starts the week on Monday", () => {
    assert.equal(parkOpsWeekStartIsoDate("2026-12-23"), "2026-12-21");
    assert.equal(parkOpsWeekEndIsoDate("2026-12-23"), "2026-12-27");
    assert.equal(parkOpsWeekStartIsoDate("2026-12-21"), "2026-12-21");
    assert.equal(parkOpsWeekStartIsoDate("2026-12-27"), "2026-12-21");
  });
});

describe("classifyParkOpsBooking", () => {
  const nowMs = Date.parse("2026-12-23T15:00:00Z");
  const today = "2026-12-23";

  it("puts a live hold in hold and an expired pending stay in cancelled", () => {
    assert.equal(
      classifyParkOpsBooking(
        item({
          status: "pending",
          holdExpiresAt: "2026-12-23T16:00:00Z",
        }),
        nowMs,
        today,
      ),
      "hold",
    );
    assert.equal(
      classifyParkOpsBooking(
        item({
          status: "pending",
          holdExpiresAt: "2026-12-23T14:00:00Z",
        }),
        nowMs,
        today,
      ),
      "cancelled",
    );
  });

  it("splits confirmed stays into upcoming, staying, and past", () => {
    assert.equal(
      classifyParkOpsBooking(
        item({ checkIn: "2026-12-24", checkOut: "2026-12-26" }),
        nowMs,
        today,
      ),
      "upcoming",
    );
    assert.equal(
      classifyParkOpsBooking(
        item({ checkIn: "2026-12-22", checkOut: "2026-12-25" }),
        nowMs,
        today,
      ),
      "staying",
    );
    assert.equal(
      classifyParkOpsBooking(
        item({ checkIn: today, checkOut: "2026-12-25" }),
        nowMs,
        today,
      ),
      "staying",
    );
    assert.equal(
      classifyParkOpsBooking(
        item({ checkIn: "2026-12-20", checkOut: "2026-12-23" }),
        nowMs,
        today,
      ),
      "past",
    );
  });

  it("groups cancelled and refunded stays together", () => {
    assert.equal(
      classifyParkOpsBooking(item({ status: "cancelled" }), nowMs, today),
      "cancelled",
    );
    assert.equal(
      classifyParkOpsBooking(item({ status: "refunded" }), nowMs, today),
      "cancelled",
    );
  });
});

describe("arrival filters", () => {
  const nowMs = Date.parse("2026-12-23T15:00:00Z");
  const today = "2026-12-23";

  it("matches confirmed and live-hold check-ins for today and this week", () => {
    const todayArrival = item({ checkIn: today, checkOut: "2026-12-24" });
    const weekArrival = item({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      checkIn: "2026-12-26",
      checkOut: "2026-12-28",
    });
    const earlierThisWeek = item({
      id: "abababab-abab-4aba-8aba-abababababab",
      checkIn: "2026-12-21",
      checkOut: "2026-12-23",
    });
    const afterWindow = item({
      id: "cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd",
      checkIn: "2026-12-30",
      checkOut: "2027-01-01",
    });
    const liveHold = item({
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      status: "pending",
      holdExpiresAt: "2026-12-23T18:00:00Z",
      checkIn: today,
      checkOut: "2026-12-24",
    });
    const cancelled = item({
      id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      status: "cancelled",
      checkIn: today,
    });

    assert.equal(isParkOpsArrivalOnDate(todayArrival, nowMs, today), true);
    assert.equal(isParkOpsArrivalOnDate(weekArrival, nowMs, today), false);
    assert.equal(isParkOpsArrivalInWeek(weekArrival, nowMs, today), true);
    assert.equal(isParkOpsArrivalInWeek(earlierThisWeek, nowMs, today), false);
    assert.equal(isParkOpsArrivalInWeek(afterWindow, nowMs, today), false);
    assert.equal(isParkOpsArrivalOnDate(liveHold, nowMs, today), true);
    assert.equal(isParkOpsArrivalOnDate(cancelled, nowMs, today), false);

    const filtered = filterParkOpsArrivals(
      [todayArrival, weekArrival, liveHold, cancelled, earlierThisWeek, afterWindow],
      nowMs,
      today,
      "week",
    );
    assert.deepEqual(
      filtered.map((row) => row.id),
      [todayArrival.id, liveHold.id, weekArrival.id],
    );
  });
});

describe("groupParkOpsBookings", () => {
  it("sorts upcoming by check-in and holds by expiry", () => {
    const nowMs = Date.parse("2026-12-23T15:00:00Z");
    const grouped = groupParkOpsBookings(
      [
        item({
          id: "11111111-1111-4111-8111-111111111111",
          checkIn: "2026-12-28",
          checkOut: "2026-12-30",
        }),
        item({
          id: "22222222-2222-4222-8222-222222222222",
          checkIn: "2026-12-24",
          checkOut: "2026-12-26",
        }),
        item({
          id: "33333333-3333-4333-8333-333333333333",
          status: "pending",
          holdExpiresAt: "2026-12-23T18:00:00Z",
        }),
        item({
          id: "44444444-4444-4444-8444-444444444444",
          status: "pending",
          holdExpiresAt: "2026-12-23T16:00:00Z",
        }),
      ],
      nowMs,
      "2026-12-23",
    );
    assert.deepEqual(
      grouped.upcoming.map((row) => row.checkIn),
      ["2026-12-24", "2026-12-28"],
    );
    assert.deepEqual(
      grouped.hold.map((row) => row.holdExpiresAt),
      ["2026-12-23T16:00:00Z", "2026-12-23T18:00:00Z"],
    );
  });

  it("sorts cancelled stays newest first and keeps a missing created time last", () => {
    const grouped = groupParkOpsBookings(
      [
        item({
          id: "55555555-5555-4555-8555-555555555555",
          status: "cancelled",
          createdAt: null,
        }),
        item({
          id: "66666666-6666-4666-8666-666666666666",
          status: "cancelled",
          createdAt: "2026-12-21T12:00:00Z",
        }),
        item({
          id: "77777777-7777-4777-8777-777777777777",
          status: "refunded",
          createdAt: "2026-12-22T12:00:00Z",
        }),
      ],
      Date.parse("2026-12-23T15:00:00Z"),
      "2026-12-23",
    );
    assert.deepEqual(
      grouped.cancelled.map((row) => row.id),
      [
        "77777777-7777-4777-8777-777777777777",
        "66666666-6666-4666-8666-666666666666",
        "55555555-5555-4555-8555-555555555555",
      ],
    );
  });
});

describe("parseParkOpsBookingRow", () => {
  it("reads guest contact, party, and snapshot amounts", () => {
    const parsed = parseParkOpsBookingRow({
      id: bookingId,
      user_id: userId,
      site_id: siteId,
      site_name: "A1",
      check_in: "2026-12-23",
      check_out: "2026-12-25",
      nights: 2,
      total_price: "96.00",
      status_name: "confirmed",
      hold_expires_at: null,
      guest_count: 3,
      adult_count: 2,
      child_ages: [8],
      age_bands_snapshot: [
        {
          code: "child",
          age_min: 0,
          age_max: 18,
          nightly_amount: 8,
          counts_toward_capacity: true,
          counts_toward_included: false,
        },
      ],
      pet_count: 1,
      pet_fee_snapshot: {
        pet_fee_amount: 5,
        pet_fee_mode: "per_night",
        pet_fee_total: 10,
      },
      pricing_rules_snapshot: {},
      created_at: "2026-12-20T12:00:00Z",
      guest_full_name: "Ada Guest",
      guest_email: "ada@example.com",
      guest_deleted: false,
    });
    assert.ok(parsed);
    assert.equal(parsed.guestEmail, "ada@example.com");
    assert.deepEqual(parsed.childAges, [8]);
    assert.equal(parsed.petFeeTotal, 10);
    assert.equal(parsed.childFeeTotal, 16);
    assert.equal(parsed.stayType, "nightly");
  });

  it("keeps a seasonal stay type from the ops list", () => {
    const parsed = parseParkOpsBookingRow({
      id: bookingId,
      user_id: userId,
      site_id: siteId,
      site_name: "A1",
      check_in: "2027-05-01",
      check_out: "2027-10-01",
      nights: 153,
      total_price: 2600,
      status_name: "confirmed",
      stay_type: "seasonal",
      hold_expires_at: null,
      guest_count: 2,
      adult_count: 2,
      child_ages: [],
      age_bands_snapshot: [],
      pet_count: 0,
      pet_fee_snapshot: null,
      pricing_rules_snapshot: null,
      created_at: "2026-12-20T12:00:00Z",
      guest_full_name: "Ada Guest",
      guest_email: "ada@example.com",
      guest_deleted: false,
    });
    assert.ok(parsed);
    assert.equal(parsed.stayType, "seasonal");
  });

  it("hides name and email for a deleted guest", () => {
    const parsed = parseParkOpsBookingRow({
      id: bookingId,
      user_id: userId,
      site_id: siteId,
      site_name: "A1",
      check_in: "2026-12-23",
      check_out: "2026-12-25",
      nights: 2,
      total_price: 80,
      status_name: "confirmed",
      hold_expires_at: null,
      guest_count: 2,
      adult_count: 2,
      child_ages: [],
      age_bands_snapshot: [],
      pet_count: 0,
      pet_fee_snapshot: null,
      pricing_rules_snapshot: null,
      created_at: "2026-12-20T12:00:00Z",
      guest_full_name: "Should Hide",
      guest_email: "hide@example.com",
      guest_deleted: true,
    });
    assert.ok(parsed);
    assert.equal(parsed.guestDeleted, true);
    assert.equal(parsed.guestFullName, null);
    assert.equal(parsed.guestEmail, null);
  });

  it("rejects a row without stay dates", () => {
    assert.equal(
      parseParkOpsBookingRow({
        id: bookingId,
        user_id: userId,
        site_id: siteId,
        status_name: "confirmed",
      }),
      undefined,
    );
  });
});

describe("childFeeTotalFromSnapshots", () => {
  it("returns 0 when the park had no age bands", () => {
    assert.equal(
      childFeeTotalFromSnapshots({
        nights: 2,
        adultCount: 2,
        childAges: [4],
        ageBandsSnapshot: [],
        pricingRulesSnapshot: {},
      }),
      0,
    );
  });

  it("returns null when children exist and the pricing snapshot is missing", () => {
    assert.equal(
      childFeeTotalFromSnapshots({
        nights: 2,
        adultCount: 2,
        childAges: [4],
        ageBandsSnapshot: [
          {
            code: "child",
            age_min: 0,
            age_max: 18,
            nightly_amount: 8,
            counts_toward_capacity: true,
            counts_toward_included: true,
          },
        ],
        pricingRulesSnapshot: null,
      }),
      null,
    );
  });
});

describe("isMissingParkOpsListRpc", () => {
  it("falls back only when the list function is missing", () => {
    assert.equal(isMissingParkOpsListRpc({ code: "PGRST202" }), true);
    assert.equal(isMissingParkOpsListRpc({ code: "42883" }), true);
    assert.equal(
      isMissingParkOpsListRpc({
        message:
          "Could not find the function public.list_campground_bookings_for_ops",
      }),
      true,
    );
    assert.equal(
      isMissingParkOpsListRpc({
        code: "42501",
        message: "permission denied for function list_campground_bookings_for_ops",
      }),
      false,
    );
    assert.equal(
      isMissingParkOpsListRpc({
        message: "park_ops required list_campground_bookings_for_ops",
      }),
      false,
    );
  });
});

describe("resolveParkOpsBookingFilters", () => {
  it("lets an arrivals filter win over a section filter", () => {
    assert.deepEqual(
      resolveParkOpsBookingFilters({
        section: "past",
        arrivals: "today",
      }),
      { section: null, arrivals: "today" },
    );
    assert.deepEqual(
      resolveParkOpsBookingFilters({ section: "hold" }),
      { section: "hold", arrivals: null },
    );
    assert.deepEqual(resolveParkOpsBookingFilters({ section: "nope" }), {
      section: null,
      arrivals: null,
    });
  });
});

describe("displayStatusForParkOpsBooking", () => {
  it("labels a current confirmed stay as staying", () => {
    assert.equal(
      displayStatusForParkOpsBooking(
        item({ checkIn: "2026-12-22", checkOut: "2026-12-25" }),
        Date.parse("2026-12-23T15:00:00Z"),
        "2026-12-23",
      ),
      "staying",
    );
  });

  it("keeps a same-day arrival badged confirmed in the arrivals view", () => {
    const booking = item({ checkIn: "2026-12-23", checkOut: "2026-12-25" });
    const nowMs = Date.parse("2026-12-23T15:00:00Z");
    assert.equal(
      badgeStatusForParkOpsBooking(booking, nowMs, "2026-12-23", false),
      "staying",
    );
    assert.equal(
      badgeStatusForParkOpsBooking(booking, nowMs, "2026-12-23", true),
      "confirmed",
    );
  });
});
