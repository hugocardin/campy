import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingPaymentAmounts,
  parseCampgroundBookingTerms,
  planCommissionAmount,
  resolveBookingPaymentMode,
} from "@/lib/owner-plans";

describe("planCommissionAmount", () => {
  it("uses the rate when it exceeds the minimum fee", () => {
    assert.equal(
      planCommissionAmount({
        stayTotal: 100,
        commissionPercent: 12,
        minimumFee: 4,
      }),
      12,
    );
  });

  it("uses the minimum fee when the rate is smaller", () => {
    assert.equal(
      planCommissionAmount({
        stayTotal: 20,
        commissionPercent: 12,
        minimumFee: 4,
      }),
      4,
    );
  });

  it("caps the commission at the stay total", () => {
    assert.equal(
      planCommissionAmount({
        stayTotal: 3,
        commissionPercent: 12,
        minimumFee: 4,
      }),
      3,
    );
  });

  it("returns 0 for a Pro plan with no commission", () => {
    assert.equal(
      planCommissionAmount({
        stayTotal: 100,
        commissionPercent: 0,
        minimumFee: 4,
      }),
      0,
    );
  });
});

describe("bookingPaymentAmounts", () => {
  it("splits a Starter pay-at-park stay into deposit and park balance", () => {
    assert.deepEqual(
      bookingPaymentAmounts({
        stayTotal: 100,
        commissionPercent: 10,
        minimumFee: 4,
        paymentMode: "pay_at_park",
      }),
      {
        commissionAmount: 10,
        depositAmount: 10,
        amountDueAtPark: 90,
        amountDueNow: 10,
      },
    );
  });

  it("charges no deposit for Pro pay-at-park", () => {
    assert.deepEqual(
      bookingPaymentAmounts({
        stayTotal: 100,
        commissionPercent: 0,
        minimumFee: 0,
        paymentMode: "pay_at_park",
      }),
      {
        commissionAmount: 0,
        depositAmount: 0,
        amountDueAtPark: 100,
        amountDueNow: 0,
      },
    );
  });
});

describe("resolveBookingPaymentMode", () => {
  it("requires a guest choice when the park offers both", () => {
    assert.equal(resolveBookingPaymentMode("both", null), null);
    assert.equal(resolveBookingPaymentMode("both", "pay_at_park"), "pay_at_park");
  });
});

describe("parseCampgroundBookingTerms", () => {
  it("reads an RPC row", () => {
    const parsed = parseCampgroundBookingTerms({
      payment_mode: "pay_at_park",
      plan_code: "standard",
      currency: "MXN",
      commission_percent: "8.00",
      minimum_fee: "3.00",
      country: "MX",
      grace_hours: 24,
      min_days_before_stay: 7,
    });
    assert.ok(parsed);
    assert.equal(parsed.planCode, "standard");
    assert.equal(parsed.commissionPercent, 8);
  });

  it("rejects a missing commission or minimum instead of treating it as zero", () => {
    const base = {
      payment_mode: "pay_at_park",
      plan_code: "starter",
      currency: "CAD",
      commission_percent: 12,
      minimum_fee: 4,
      country: "CA",
      grace_hours: 24,
      min_days_before_stay: 7,
    };
    assert.equal(
      parseCampgroundBookingTerms({ ...base, commission_percent: null }),
      null,
    );
    assert.equal(
      parseCampgroundBookingTerms({ ...base, minimum_fee: "" }),
      null,
    );
    assert.equal(
      parseCampgroundBookingTerms({ ...base, grace_hours: undefined }),
      null,
    );
  });
});

describe("planCommissionAmount zero rate", () => {
  it("returns zero when the rate is zero, matching Pro with no minimum", () => {
    assert.equal(
      planCommissionAmount({
        stayTotal: 100,
        commissionPercent: 0,
        minimumFee: 0,
      }),
      0,
    );
  });
});
