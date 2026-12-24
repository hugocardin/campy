import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatStayTypeParam,
  isSeasonalStayType,
  parseStayType,
} from "./stay-type";

describe("parseStayType", () => {
  it("accepts seasonal and nightly", () => {
    assert.equal(parseStayType("seasonal"), "seasonal");
    assert.equal(parseStayType(" Nightly "), "nightly");
  });

  it("rejects unknown values", () => {
    assert.equal(parseStayType("camping"), undefined);
    assert.equal(parseStayType(""), undefined);
  });

  it("writes seasonal to the URL and omits the nightly default", () => {
    assert.equal(formatStayTypeParam("seasonal"), "seasonal");
    assert.equal(formatStayTypeParam("nightly"), undefined);
    assert.equal(isSeasonalStayType("seasonal"), true);
  });
});
