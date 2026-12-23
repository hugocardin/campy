import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  listingRegionFilterKey,
  listingRegionMatchValues,
  resolveListingRegionCode,
  uniqueListingRegionFilterKeys,
} from "./listing-regions";

describe("resolveListingRegionCode", () => {
  it("keeps Canadian codes and aliases", () => {
    assert.equal(resolveListingRegionCode("BC"), "BC");
    assert.equal(resolveListingRegionCode("Québec"), "QC");
    assert.equal(resolveListingRegionCode("Que."), "QC");
  });

  it("resolves US and MX codes without treating CA as Canada", () => {
    assert.equal(resolveListingRegionCode("WA"), "WA");
    assert.equal(resolveListingRegionCode("Washington"), "WA");
    assert.equal(resolveListingRegionCode("CA"), "CA");
    assert.equal(resolveListingRegionCode("California"), "CA");
    assert.equal(resolveListingRegionCode("Californie"), "CA");
    assert.equal(resolveListingRegionCode("BCS"), "BCS");
    assert.equal(resolveListingRegionCode("Baja California Sur"), "BCS");
    assert.equal(resolveListingRegionCode("QUE"), "QUE");
    assert.equal(resolveListingRegionCode("Querétaro"), "QUE");
  });

  it("rejects unknown and malicious values", () => {
    assert.equal(resolveListingRegionCode("unknown"), null);
    assert.equal(resolveListingRegionCode("%"), null);
    assert.equal(resolveListingRegionCode('a",b.eq.c'), null);
  });
});

describe("listing region filter keys", () => {
  it("collapses CA / US / MX aliases to canonical codes", () => {
    assert.equal(listingRegionFilterKey("Washington"), "WA");
    assert.deepEqual(
      uniqueListingRegionFilterKeys([
        "BC",
        "British Columbia",
        "WA",
        "Washington",
        "BCS",
        "Weird",
      ]),
      ["BC", "BCS", "WA"],
    );
  });
});

describe("listingRegionMatchValues", () => {
  it("expands US and MX aliases and ignores other regions", () => {
    const washington = listingRegionMatchValues("WA");
    assert.ok(washington.includes("WA"));
    assert.ok(washington.includes("Washington"));
    const baja = listingRegionMatchValues("BCS", ["Baja California Sur"]);
    assert.ok(baja.includes("BCS"));
    assert.ok(baja.includes("Baja California Sur"));
    assert.deepEqual(listingRegionMatchValues("%"), []);
  });
});
