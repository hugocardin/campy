import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CampgroundSiteFilters } from "./campground-search";
import {
  advancedFilterCount,
  advancedFiltersDraftEqual,
  amenityCodesPreservingPets,
  parkAmenityOptionsForUi,
} from "./search-advanced-filters";

const emptyFilters: CampgroundSiteFilters = {
  amps: [],
  water: false,
  sewer: false,
  fullHookup: false,
  dumpStation: false,
  siteTypes: [],
  amenityCodes: [],
};

describe("parkAmenityOptionsForUi", () => {
  it("drops Pet friendly and keeps other catalog codes", () => {
    assert.deepEqual(
      parkAmenityOptionsForUi([
        { code: "WIFI" },
        { code: "PET FRIENDLY" },
        { code: "FIRE PIT" },
      ]),
      [{ code: "WIFI" }, { code: "FIRE PIT" }],
    );
  });
});

describe("amenityCodesPreservingPets", () => {
  it("keeps pet-friendly when pets are present and drops it otherwise", () => {
    assert.deepEqual(
      amenityCodesPreservingPets(["WIFI", "PET_FRIENDLY"], 1),
      ["PET_FRIENDLY", "WIFI"],
    );
    assert.deepEqual(amenityCodesPreservingPets(["WIFI", "PET_FRIENDLY"], 0), [
      "WIFI",
    ]);
  });
});

describe("advancedFilterCount", () => {
  it("counts drawer filters and ignores pet-friendly from guests", () => {
    assert.equal(
      advancedFilterCount({
        province: "BC",
        country: "CA",
        filters: {
          ...emptyFilters,
          stayKind: "camping",
          fullHookup: true,
          amps: [30],
          dumpStation: true,
          maxPrice: 80,
          amenityCodes: ["WIFI", "PET_FRIENDLY"],
        },
      }),
      7,
    );
  });

  it("returns 0 when only base-bar party amenities are set", () => {
    assert.equal(
      advancedFilterCount({
        province: "",
        filters: { ...emptyFilters, amenityCodes: ["PET_FRIENDLY"] },
      }),
      0,
    );
  });
});

describe("advancedFiltersDraftEqual", () => {
  const draft = {
    province: "BC",
    country: "",
    stayKind: "camping" as const,
    siteBuckets: ["rv" as const],
    amps: [30 as const],
    water: false,
    sewer: false,
    fullHookup: true,
    dumpStation: false,
    rigDraft: "35",
    rigUnit: "ft" as const,
    maxPriceDraft: "80",
    amenityCodes: ["WIFI", "FIRE_PIT"],
  };

  it("treats amenity order as equal and flags a changed max price", () => {
    assert.equal(
      advancedFiltersDraftEqual(draft, {
        ...draft,
        amenityCodes: ["FIRE_PIT", "WIFI"],
      }),
      true,
    );
    assert.equal(
      advancedFiltersDraftEqual(draft, { ...draft, maxPriceDraft: "40" }),
      false,
    );
  });
});
