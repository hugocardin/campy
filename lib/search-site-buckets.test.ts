import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  expandSearchSiteBuckets,
  formatSearchSiteBucketsParam,
  parseSearchSiteBuckets,
  siteBucketsForStayKind,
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

  it("treats empty or unknown bucket lists as any site type", () => {
    assert.deepEqual(parseSearchSiteBuckets(""), []);
    assert.deepEqual(parseSearchSiteBuckets(undefined), []);
    assert.deepEqual(parseSearchSiteBuckets("yurt,rv_tent"), []);
    assert.deepEqual(expandSearchSiteBuckets([]), []);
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

  it("drops buckets that conflict with stay kind", () => {
    assert.deepEqual(siteBucketsForStayKind(["rv", "cabin"], "camping"), [
      "rv",
    ]);
    assert.deepEqual(siteBucketsForStayKind(["rv", "tent", "cabin"], "lodging"), [
      "cabin",
    ]);
    assert.deepEqual(siteBucketsForStayKind(["rv", "cabin"], undefined), [
      "rv",
      "cabin",
    ]);
  });
});
