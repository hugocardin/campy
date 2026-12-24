import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  guestAssistantCheckoutHref,
  parseCheckAvailabilityInput,
  parseCreateHoldInput,
  parseGuestAssistantAmp,
  parseGuestAssistantAmps,
  parseGuestAssistantRigLength,
  parseGuestAssistantSiteTypes,
  parseQuotePriceInput,
  parseSearchCampgroundsInput,
} from "./tools";

const CAMP = "11111111-1111-4111-8111-111111111111";
const SITE = "22222222-2222-4222-8222-222222222222";
const SEASON = "33333333-3333-4333-8333-333333333333";

describe("guest assistant amp outlets", () => {
  it("treats 15/20 as the low-tier outlet stored as 15", () => {
    assert.equal(parseGuestAssistantAmp(15), 15);
    assert.equal(parseGuestAssistantAmp("15/20"), 15);
    assert.equal(parseGuestAssistantAmp(30), 30);
    assert.equal(parseGuestAssistantAmp(50), 50);
  });

  it("rejects 20 A as a separate outlet", () => {
    assert.equal(parseGuestAssistantAmp(20), undefined);
    assert.deepEqual(parseGuestAssistantAmps([20]), {
      ok: false,
      code: "amp_20_not_separate",
    });
    assert.deepEqual(parseGuestAssistantAmps(["20a"]), {
      ok: false,
      code: "amp_20_not_separate",
    });
    assert.deepEqual(parseGuestAssistantAmps([" 20 A "]), {
      ok: false,
      code: "amp_20_not_separate",
    });
    assert.deepEqual(parseGuestAssistantAmps([15, 30]), {
      ok: true,
      value: [15, 30],
    });
  });
});

describe("guest assistant rig length and site types", () => {
  it("stores rig length in feet and converts metres", () => {
    assert.deepEqual(parseGuestAssistantRigLength({ rigLength: 32, rigUnit: "ft" }), {
      ok: true,
      value: 32,
    });
    const metres = parseGuestAssistantRigLength({ rigLength: 10, rigUnit: "m" });
    assert.equal(metres.ok, true);
    if (metres.ok) {
      assert.ok(metres.value != null && metres.value > 32 && metres.value < 33);
    }
    assert.equal(
      parseGuestAssistantRigLength({ rigLength: 400, rigUnit: "ft" }).ok,
      false,
    );
  });

  it("accepts catalog site type codes and rejects junk", () => {
    assert.deepEqual(parseGuestAssistantSiteTypes(["rv", "TENT"]), {
      ok: true,
      value: ["RV", "TENT"],
    });
    assert.equal(parseGuestAssistantSiteTypes(["not a type"]).ok, false);
  });
});

describe("guest assistant tool validation", () => {
  it("accepts a nightly search with dates and party", () => {
    const parsed = parseSearchCampgroundsInput({
      q: "Banff",
      province: "AB",
      checkIn: "2027-07-01",
      lastNight: "2027-07-03",
      guests: 2,
      amps: ["15/20"],
      siteTypes: ["RV"],
      rigLength: 28,
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.value.stayType, "nightly");
      assert.equal(parsed.value.checkOut, "2027-07-04");
      assert.deepEqual(parsed.value.amps, [15]);
      assert.deepEqual(parsed.value.siteTypes, ["RV"]);
    }
  });

  it("rejects inverted dates, seasonal nightly dates, and bad ids", () => {
    assert.equal(
      parseSearchCampgroundsInput({
        checkIn: "2027-07-04",
        lastNight: "2027-07-01",
      }).ok,
      false,
    );
    assert.equal(
      parseSearchCampgroundsInput({
        stayType: "seasonal",
        checkIn: "2027-07-01",
        lastNight: "2027-07-03",
      }).ok,
      false,
    );
    assert.equal(
      parseCheckAvailabilityInput({
        campgroundId: "nope",
        siteId: SITE,
        checkIn: "2027-07-01",
        lastNight: "2027-07-03",
      }).ok,
      false,
    );
  });

  it("requires a season for seasonal quotes and an explicit guest ask for holds", () => {
    assert.equal(
      parseQuotePriceInput({
        campgroundId: CAMP,
        siteId: SITE,
        stayType: "seasonal",
      }).ok,
      false,
    );
    assert.equal(
      parseCreateHoldInput({
        campgroundId: CAMP,
        siteId: SITE,
        checkIn: "2027-07-01",
        lastNight: "2027-07-03",
      }).ok,
      false,
    );
    const hold = parseCreateHoldInput({
      campgroundId: CAMP,
      siteId: SITE,
      checkIn: "2027-07-01",
      lastNight: "2027-07-03",
      guests: 2,
      guestAsked: true,
    });
    assert.equal(hold.ok, true);
    if (hold.ok) {
      assert.equal(
        guestAssistantCheckoutHref(hold.value),
        `/campgrounds/${CAMP}/sites/${SITE}/book?checkIn=2027-07-01&lastNight=2027-07-03&guests=2`,
      );
    }
    const seasonal = parseCreateHoldInput({
      campgroundId: CAMP,
      siteId: SITE,
      stayType: "seasonal",
      seasonId: SEASON,
      guestAsked: true,
    });
    assert.equal(seasonal.ok, true);
    if (seasonal.ok) {
      assert.match(
        guestAssistantCheckoutHref(seasonal.value),
        /stayType=seasonal/,
      );
    }
  });
});
