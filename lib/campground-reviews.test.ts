import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatAverageRating,
  parseReviewBody,
  parseReviewFlagReason,
  parseReviewHideReason,
  parseReviewRating,
  planCampgroundReviewUpdate,
  REVIEW_BODY_MAX_LENGTH,
  REVIEW_FLAG_REASON_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
  roundAverageRating,
  shouldShowReviewSummary,
} from "./campground-reviews";

const SAMPLE_REVIEW_ID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_USER_ID = "22222222-2222-4222-8222-222222222222";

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

describe("parseReviewFlagReason", () => {
  it("requires a non-empty trimmed reason", () => {
    assert.deepEqual(parseReviewFlagReason(null), {
      ok: false,
      reason: "missing",
    });
    assert.deepEqual(parseReviewFlagReason("   "), {
      ok: false,
      reason: "missing",
    });
    assert.deepEqual(parseReviewFlagReason("Spam"), {
      ok: true,
      reason: "Spam",
    });
  });

  it("rejects oversized reasons", () => {
    assert.deepEqual(
      parseReviewFlagReason("a".repeat(REVIEW_FLAG_REASON_MAX_LENGTH + 1)),
      { ok: false, reason: "too_long" },
    );
  });
});

describe("parseReviewHideReason", () => {
  it("allows empty as null", () => {
    assert.deepEqual(parseReviewHideReason(null), {
      ok: true,
      reason: null,
    });
    assert.deepEqual(parseReviewHideReason(""), {
      ok: true,
      reason: null,
    });
    assert.deepEqual(parseReviewHideReason("Off-topic"), {
      ok: true,
      reason: "Off-topic",
    });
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

describe("planCampgroundReviewUpdate", () => {
  it("plans an update with valid id, rating, and body", () => {
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: SAMPLE_REVIEW_ID,
        rating: 4,
        body: "Nice stay",
        userId: SAMPLE_USER_ID,
      }),
      {
        kind: "update",
        reviewId: SAMPLE_REVIEW_ID,
        rating: 4,
        body: "Nice stay",
      },
    );
  });

  it("rejects unauthenticated before id / rating checks", () => {
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: "not-a-uuid",
        rating: 5,
        body: null,
        userId: null,
      }),
      { kind: "reject", reason: "unauthenticated" },
    );
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: SAMPLE_REVIEW_ID,
        rating: 5,
        body: null,
        userId: null,
      }),
      { kind: "reject", reason: "unauthenticated" },
    );
  });

  it("rejects malformed review id (no insert fallback)", () => {
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: "not-a-uuid",
        rating: 5,
        body: null,
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "invalid_id" },
    );
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: "",
        rating: 5,
        body: null,
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "invalid_id" },
    );
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: null,
        rating: 5,
        body: null,
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "invalid_id" },
    );
  });

  it("rejects missing / invalid rating and body errors", () => {
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: SAMPLE_REVIEW_ID,
        rating: null,
        body: null,
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "rating_missing" },
    );
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: SAMPLE_REVIEW_ID,
        rating: 9,
        body: null,
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "rating_invalid" },
    );
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: SAMPLE_REVIEW_ID,
        rating: 3,
        body: "a".repeat(REVIEW_BODY_MAX_LENGTH + 1),
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "body_too_long" },
    );
    assert.deepEqual(
      planCampgroundReviewUpdate({
        reviewId: SAMPLE_REVIEW_ID,
        rating: 3,
        body: 12,
        userId: SAMPLE_USER_ID,
      }),
      { kind: "reject", reason: "body_invalid" },
    );
  });
});
