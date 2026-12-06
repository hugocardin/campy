import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatAverageRating,
  parseReviewBody,
  parseReviewRating,
  REVIEW_BODY_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
} from "./campground-reviews";

describe("parseReviewRating", () => {
  it("accepts integers in range", () => {
    assert.deepEqual(parseReviewRating(1), { ok: true, rating: 1 });
    assert.deepEqual(parseReviewRating(5), { ok: true, rating: 5 });
    assert.deepEqual(parseReviewRating("3"), { ok: true, rating: 3 });
  });

  it("rejects missing / out of range / non-integers", () => {
    assert.deepEqual(parseReviewRating(null), { ok: false, reason: "missing" });
    assert.deepEqual(parseReviewRating(""), { ok: false, reason: "missing" });
    assert.deepEqual(parseReviewRating(0), { ok: false, reason: "invalid" });
    assert.deepEqual(parseReviewRating(REVIEW_RATING_MAX + 1), {
      ok: false,
      reason: "invalid",
    });
    assert.deepEqual(parseReviewRating(REVIEW_RATING_MIN - 1), {
      ok: false,
      reason: "invalid",
    });
    assert.deepEqual(parseReviewRating(3.5), { ok: false, reason: "invalid" });
    assert.deepEqual(parseReviewRating("3.0"), { ok: false, reason: "invalid" });
    assert.deepEqual(parseReviewRating("abc"), { ok: false, reason: "invalid" });
  });
});

describe("parseReviewBody", () => {
  it("treats empty / whitespace as null", () => {
    assert.deepEqual(parseReviewBody(null), { ok: true, body: null });
    assert.deepEqual(parseReviewBody("   "), { ok: true, body: null });
    assert.deepEqual(parseReviewBody("\n\t"), { ok: true, body: null });
  });

  it("trims and collapses whitespace", () => {
    assert.deepEqual(parseReviewBody("  Great  park \n"), {
      ok: true,
      body: "Great park",
    });
  });

  it("rejects oversized bodies", () => {
    const tooLong = "a".repeat(REVIEW_BODY_MAX_LENGTH + 1);
    assert.deepEqual(parseReviewBody(tooLong), {
      ok: false,
      reason: "too_long",
    });
  });

  it("rejects non-strings", () => {
    assert.deepEqual(parseReviewBody(12), { ok: false, reason: "invalid" });
  });
});

describe("formatAverageRating", () => {
  it("formats whole and fractional averages", () => {
    assert.equal(formatAverageRating(4), "4");
    assert.equal(formatAverageRating(4.2), "4.2");
    assert.equal(formatAverageRating(4.25), "4.3");
    assert.equal(formatAverageRating(null), null);
  });
});
