import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SEARCH_VIEW_MODE,
  formatSearchViewModeParam,
  parseSearchViewMode,
} from "./search-view-mode";

describe("parseSearchViewMode", () => {
  it("defaults unknown and empty values to split", () => {
    assert.equal(parseSearchViewMode(undefined), DEFAULT_SEARCH_VIEW_MODE);
    assert.equal(parseSearchViewMode(""), "split");
    assert.equal(parseSearchViewMode("grid"), "split");
  });

  it("accepts split, list, and map case-insensitively", () => {
    assert.equal(parseSearchViewMode("LIST"), "list");
    assert.equal(parseSearchViewMode(" map "), "map");
    assert.equal(parseSearchViewMode("split"), "split");
  });
});

describe("formatSearchViewModeParam", () => {
  it("omits the default split mode", () => {
    assert.equal(formatSearchViewModeParam("split"), undefined);
    assert.equal(formatSearchViewModeParam(undefined), undefined);
  });

  it("emits list and map", () => {
    assert.equal(formatSearchViewModeParam("list"), "list");
    assert.equal(formatSearchViewModeParam("map"), "map");
  });
});
