import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyListingCountryChange } from "./campground-form-utils";

describe("applyListingCountryChange", () => {
  const base = {
    country: "CA",
    province: "BC",
    postal: "V6B 1A1",
    currency: "CAD" as const,
  };

  it("switches region list context, clears invalid region/postal, and sets default currency", () => {
    const next = applyListingCountryChange(base, "US", { currencyLocked: false });
    assert.equal(next.country, "US");
    assert.equal(next.province, "");
    assert.equal(next.postal, "");
    assert.equal(next.currency, "USD");
  });

  it("keeps a locked listing currency when the country changes", () => {
    const next = applyListingCountryChange(base, "MX", { currencyLocked: true });
    assert.equal(next.country, "MX");
    assert.equal(next.currency, "CAD");
  });

  it("keeps a region and postal that remain valid for the same country", () => {
    const next = applyListingCountryChange(base, "CA", { currencyLocked: false });
    assert.equal(next.province, "BC");
    assert.equal(next.postal, "V6B 1A1");
    assert.equal(next.currency, "CAD");
  });

  it("clears a 5-digit postal when switching between US and MX", () => {
    const us = {
      country: "US",
      province: "WA",
      postal: "98304",
      currency: "USD" as const,
    };
    const toMx = applyListingCountryChange(us, "MX", { currencyLocked: false });
    assert.equal(toMx.country, "MX");
    assert.equal(toMx.postal, "");
    const backToUs = applyListingCountryChange(
      { ...toMx, postal: "23450" },
      "US",
      { currencyLocked: false },
    );
    assert.equal(backToUs.country, "US");
    assert.equal(backToUs.postal, "");
  });
});
