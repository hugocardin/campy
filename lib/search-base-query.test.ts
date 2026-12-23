import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyBaseSearchToSiteFilters,
  parseSiteFiltersWithBaseSearch,
  readBaseSearchUrl,
} from "./search-base-query";
import type { CampgroundSiteFilters } from "./campground-search";

const LODGING = new Set(["LODGING"]);

function emptyFilters(
  overrides: Partial<CampgroundSiteFilters> = {},
): CampgroundSiteFilters {
  return {
    amps: [],
    water: false,
    sewer: false,
    fullHookup: false,
    dumpStation: false,
    siteTypes: [],
    amenityCodes: [],
    ...overrides,
  };
}

describe("readBaseSearchUrl", () => {
  it("drops cabin when stay is camping", () => {
    const base = readBaseSearchUrl({
      siteTypes: "cabin",
      stayKind: "camping",
    });
    assert.deepEqual(base.siteBuckets, []);
    assert.equal(base.siteBucketsActive, true);
  });

  it("keeps only cabin when stay is lodging", () => {
    const base = readBaseSearchUrl({
      siteTypes: "rv,cabin",
      stayKind: "lodging",
    });
    assert.deepEqual(base.siteBuckets, ["cabin"]);
  });
});

describe("applyBaseSearchToSiteFilters", () => {
  it("strips lodging codes when stay is camping", () => {
    const next = applyBaseSearchToSiteFilters(
      emptyFilters({ stayKind: "camping" }),
      readBaseSearchUrl({ siteTypes: "cabin" }),
      LODGING,
    );
    assert.deepEqual(next.siteTypes, []);
  });

  it("clears driveway and rig length when buckets become lodging-only", () => {
    const parsed = parseSiteFiltersWithBaseSearch(
      {
        siteTypes: "cabin",
        driveway: "pull_through",
        rigLength: "32",
      },
      LODGING,
    );
    assert.deepEqual(parsed.filters.siteTypes, ["LODGING"]);
    assert.equal(parsed.filters.drivewayType, undefined);
    assert.equal(parsed.filters.rigLength, undefined);
  });

  it("adds pet-friendly and party size when pets are set", () => {
    const parsed = parseSiteFiltersWithBaseSearch(
      { adults: "2", pets: "1" },
      LODGING,
    );
    assert.equal(parsed.filters.guests, 2);
    assert.equal(parsed.filters.adults, 2);
    assert.deepEqual(parsed.filters.childAges, []);
    assert.deepEqual(parsed.filters.amenityCodes, ["PET_FRIENDLY"]);
    assert.equal(parsed.filters.pets, 1);
    assert.equal(parsed.base.partyExplicit, true);
  });

  it("keeps child ages on the site filters for search RPCs", () => {
    const parsed = parseSiteFiltersWithBaseSearch(
      { adults: "2", childAges: "4,9" },
      LODGING,
    );
    assert.equal(parsed.filters.adults, 2);
    assert.deepEqual(parsed.filters.childAges, [4, 9]);
    assert.equal(parsed.filters.guests, 4);
  });
});
