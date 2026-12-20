import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyFullHookupPreset,
  customHookupsVisible,
  fullHookupPresetFromFilters,
  toggleFullHookupPreset,
} from "./search-hookup-preset";

describe("fullHookupPresetFromFilters", () => {
  it("reads exclusive 30A and 50A presets", () => {
    assert.equal(
      fullHookupPresetFromFilters({
        amps: [30],
        fullHookup: true,
      }),
      30,
    );
    assert.equal(
      fullHookupPresetFromFilters({
        amps: [50],
        fullHookup: true,
      }),
      50,
    );
  });

  it("does not treat custom water+sewer+30A as a preset", () => {
    assert.equal(
      fullHookupPresetFromFilters({
        amps: [30],
        fullHookup: false,
      }),
      null,
    );
  });

  it("leaves legacy any-amp full hookup without a 30/50 preset", () => {
    assert.equal(
      fullHookupPresetFromFilters({
        amps: [],
        fullHookup: true,
      }),
      null,
    );
  });
});

describe("toggleFullHookupPreset", () => {
  it("sets water, sewer, and the chosen amp, then clears on a second click", () => {
    const on30 = toggleFullHookupPreset(
      { amps: [], fullHookup: false },
      30,
    );
    assert.deepEqual(on30, applyFullHookupPreset(30));
    assert.equal(customHookupsVisible(on30), false);
    const cleared = toggleFullHookupPreset(on30, 30);
    assert.deepEqual(cleared, applyFullHookupPreset(null));
    assert.equal(customHookupsVisible(cleared), true);
  });

  it("switches from 30A to 50A", () => {
    const next = toggleFullHookupPreset(
      { amps: [30], fullHookup: true },
      50,
    );
    assert.deepEqual(next, applyFullHookupPreset(50));
  });
});
