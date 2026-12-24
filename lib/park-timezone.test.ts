import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  OPERATOR_FALLBACK_TIME_ZONE,
  PARK_TIME_ZONES,
  isValidIanaTimeZone,
  parkTimeZoneOptions,
  parseParkTimeZoneWrite,
  resolveParkTimeZone,
  resolveParkTimeZoneWrite,
  zonedCalendarNow,
} from "./park-timezone";

describe("resolveParkTimeZone", () => {
  it("uses a valid park timezone when provided", () => {
    assert.equal(
      resolveParkTimeZone("America/Vancouver"),
      "America/Vancouver",
    );
  });

  it("falls back silently when park TZ is missing or empty", () => {
    assert.equal(resolveParkTimeZone(null), OPERATOR_FALLBACK_TIME_ZONE);
    assert.equal(resolveParkTimeZone(undefined), OPERATOR_FALLBACK_TIME_ZONE);
    assert.equal(resolveParkTimeZone(""), OPERATOR_FALLBACK_TIME_ZONE);
    assert.equal(resolveParkTimeZone("  "), OPERATOR_FALLBACK_TIME_ZONE);
    assert.equal(OPERATOR_FALLBACK_TIME_ZONE, "America/Toronto");
  });

  it("warns and falls back when a non-empty park TZ is invalid", () => {
    const warnings: unknown[][] = [];
    const resolved = resolveParkTimeZone("America/Vancover", {
      warn: (...args) => {
        warnings.push(args);
      },
    });
    assert.equal(resolved, OPERATOR_FALLBACK_TIME_ZONE);
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0]?.[0]), /invalid park IANA timezone/);
    assert.equal(warnings[0]?.[1], "America/Vancover");
  });
});

describe("parseParkTimeZoneWrite", () => {
  it("accepts trimmed IANA ids and rejects junk", () => {
    assert.equal(parseParkTimeZoneWrite(" America/Vancouver "), "America/Vancouver");
    assert.equal(parseParkTimeZoneWrite("America/Toronto"), "America/Toronto");
    assert.equal(parseParkTimeZoneWrite(""), undefined);
    assert.equal(parseParkTimeZoneWrite("nope"), undefined);
    assert.equal(parseParkTimeZoneWrite(null), undefined);
  });
});

describe("resolveParkTimeZoneWrite", () => {
  it("defaults a missing create value and rejects a missing update value", () => {
    assert.equal(
      resolveParkTimeZoneWrite(undefined, { defaultIfMissing: true }),
      OPERATOR_FALLBACK_TIME_ZONE,
    );
    assert.equal(
      resolveParkTimeZoneWrite("", { defaultIfMissing: false }),
      undefined,
    );
    assert.equal(
      resolveParkTimeZoneWrite("America/Mazatlan", { defaultIfMissing: false }),
      "America/Mazatlan",
    );
  });
});

describe("parkTimeZoneOptions", () => {
  it("includes the curated list and keeps a valid custom current zone", () => {
    assert.equal(PARK_TIME_ZONES.includes("America/Toronto"), true);
    assert.deepEqual(parkTimeZoneOptions("America/Toronto")[0], "America/St_Johns");
    assert.equal(parkTimeZoneOptions("Pacific/Auckland")[0], "Pacific/Auckland");
  });
});

describe("isValidIanaTimeZone", () => {
  it("accepts IANA ids and rejects junk", () => {
    assert.equal(isValidIanaTimeZone("America/Toronto"), true);
    assert.equal(isValidIanaTimeZone("UTC"), true);
    assert.equal(isValidIanaTimeZone("nope"), false);
  });
});

describe("zonedCalendarNow", () => {
  it("keeps the local calendar day on the last evening of a Canadian month", () => {
    // 2026-03-31 23:30 America/Toronto = 2026-04-01 03:30 UTC
    const instant = new Date("2026-04-01T03:30:00.000Z");
    const zoned = zonedCalendarNow("America/Toronto", instant);
    assert.equal(zoned.getUTCFullYear(), 2026);
    assert.equal(zoned.getUTCMonth(), 2); // March
    assert.equal(zoned.getUTCDate(), 31);
  });

  it("uses the Vancouver calendar day west of Toronto", () => {
    // 2026-03-31 21:30 America/Vancouver = 2026-04-01 04:30 UTC
    const instant = new Date("2026-04-01T04:30:00.000Z");
    const zoned = zonedCalendarNow("America/Vancouver", instant);
    assert.equal(zoned.getUTCFullYear(), 2026);
    assert.equal(zoned.getUTCMonth(), 2);
    assert.equal(zoned.getUTCDate(), 31);
  });

  it("throws when the timezone is not a valid IANA id", () => {
    assert.throws(
      () => zonedCalendarNow("Not/AZone", new Date("2026-04-01T03:30:00.000Z")),
      /timeZone|RangeError|Invalid/i,
    );
  });
});
