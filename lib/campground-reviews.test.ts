import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatAverageRating,
  parseReviewBody,
  parseReviewRating,
  REVIEW_BODY_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
  roundAverageRating,
  shouldShowReviewSummary,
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

  it("preserves internal newlines without gluing words", () => {
    assert.deepEqual(parseReviewBody("Great\npark"), {
      ok: true,
      body: "Great\npark",
    });
    assert.deepEqual(parseReviewBody("Great site.\nClean showers"), {
      ok: true,
      body: "Great site.\nClean showers",
    });
    assert.deepEqual(parseReviewBody("  Great  park \n"), {
      ok: true,
      body: "Great park",
    });
  });

  it("normalizes CRLF and strips other controls", () => {
    assert.deepEqual(parseReviewBody("A\r\nB\rC"), {
      ok: true,
      body: "A\nB\nC",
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

describe("roundAverageRating", () => {
  it("rounds to one decimal", () => {
    assert.equal(roundAverageRating(4), 4);
    assert.equal(roundAverageRating(4.25), 4.3);
    assert.equal(roundAverageRating(null), null);
  });
});

describe("formatAverageRating", () => {
  it("keeps one decimal for whole numbers", () => {
    assert.equal(formatAverageRating("en-CA", 5), "5.0");
    assert.equal(formatAverageRating("en-CA", 4.5), "4.5");
  });
});

describe("shouldShowReviewSummary", () => {
  it("shows only when average is finite and count > 0", () => {
    assert.equal(shouldShowReviewSummary(4.5, 1), true);
    assert.equal(shouldShowReviewSummary(4.5, 2), true);
    assert.equal(shouldShowReviewSummary(4.5, 0), false);
    assert.equal(shouldShowReviewSummary(null, 3), false);
    assert.equal(shouldShowReviewSummary(4.5, null), false);
    assert.equal(shouldShowReviewSummary(Number.NaN, 2), false);
  });
});
