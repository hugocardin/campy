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

describe("roundAverageRating / formatAverageRating", () => {
  it("rounds and formats", () => {
    assert.equal(roundAverageRating(4), 4);
    assert.equal(roundAverageRating(4.25), 4.3);
    assert.equal(roundAverageRating(null), null);
    assert.equal(formatAverageRating(4), "4");
    assert.equal(formatAverageRating(4.2), "4.2");
  });
});
