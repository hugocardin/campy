import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  expandSearchSiteBuckets,
  formatSearchSiteBucketsParam,
  parseSearchSiteBuckets,
  siteBucketsFromLegacyTypes,
} from "./search-site-buckets";

describe("search site buckets", () => {
  it("parses rv, tent, and cabin and ignores rv_tent", () => {
    assert.deepEqual(parseSearchSiteBuckets("tent,RV,cabin,rv_tent"), [
      "rv",
      "tent",
      "cabin",
    ]);
    assert.equal(formatSearchSiteBucketsParam([]), undefined);
    assert.equal(formatSearchSiteBucketsParam(["cabin", "rv"]), "rv,cabin");
  });

  it("expands rv and tent to include RV_AND_TENT", () => {
    assert.deepEqual(expandSearchSiteBuckets(["rv"]), ["RV", "RV_AND_TENT"]);
    assert.deepEqual(expandSearchSiteBuckets(["tent"]), [
      "RV_AND_TENT",
      "TENT",
    ]);
    assert.deepEqual(expandSearchSiteBuckets(["cabin"]), ["LODGING"]);
    assert.deepEqual(expandSearchSiteBuckets(["rv", "tent"]), [
      "RV",
      "RV_AND_TENT",
      "TENT",
    ]);
    assert.deepEqual(expandSearchSiteBuckets([]), []);
  });

  it("maps legacy exact codes onto the visible buckets", () => {
    assert.deepEqual(siteBucketsFromLegacyTypes(["RV"]), ["rv"]);
    assert.deepEqual(siteBucketsFromLegacyTypes(["RV_AND_TENT"]), [
      "rv",
      "tent",
    ]);
    assert.deepEqual(siteBucketsFromLegacyTypes(["LODGING"]), ["cabin"]);
  });
});
