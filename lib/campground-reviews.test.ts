import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CAMPGROUND_REVIEWS_PAGE_LIMIT,
  clampReviewPageLimit,
  formatAverageRating,
  parseReviewBody,
  parseReviewFlagReason,
  parseReviewHideReason,
  parseReviewListCursor,
  parseReviewOwnerReply,
  parseReviewRating,
  planCampgroundReviewUpdate,
  REVIEW_BODY_MAX_LENGTH,
  REVIEW_FLAG_REASON_MAX_LENGTH,
  REVIEW_OWNER_REPLY_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
  roundAverageRating,
  shouldShowReviewSummary,
  takeReviewListPage,
} from "./campground-reviews";

const SAMPLE_REVIEW_ID = "11111111-1111-4111-8111-111111111111";
const SAMPLE_USER_ID = "22222222-2222-4222-8222-222222222222";
const SAMPLE_REVIEW_ID_2 = "33333333-3333-4333-8333-333333333333";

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

  it("does not rewrite Unicode spaces in guest body typography", () => {
    assert.deepEqual(parseReviewBody("Great\u00A0park"), {
      ok: true,
      body: "Great\u00A0park",
    });
  });

  it("treats NBSP-only body as empty via trim (no stored rewrite)", () => {
    assert.deepEqual(parseReviewBody("\u00A0\u00A0"), {
      ok: true,
      body: null,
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
  it("requires a non-empty reason (#117)", () => {
    assert.deepEqual(parseReviewHideReason(null), {
      ok: false,
      reason: "missing",
    });
    assert.deepEqual(parseReviewHideReason(""), {
      ok: false,
      reason: "missing",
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

describe("clampReviewPageLimit", () => {
  it("clamps to 1..PAGE_LIMIT and defaults non-finite", () => {
    assert.equal(clampReviewPageLimit(10), 10);
    assert.equal(clampReviewPageLimit(0), 1);
    assert.equal(clampReviewPageLimit(-1), 1);
    assert.equal(clampReviewPageLimit(Number.NaN), CAMPGROUND_REVIEWS_PAGE_LIMIT);
    assert.equal(clampReviewPageLimit(999), CAMPGROUND_REVIEWS_PAGE_LIMIT);
    assert.equal(clampReviewPageLimit("12"), 12);
    assert.equal(clampReviewPageLimit(undefined), CAMPGROUND_REVIEWS_PAGE_LIMIT);
  });
});

describe("parseReviewListCursor", () => {
  it("accepts a createdAt + uuid pair", () => {
    assert.deepEqual(
      parseReviewListCursor({
        createdAt: "2026-12-06T02:00:00.000Z",
        id: SAMPLE_REVIEW_ID,
      }),
      {
        ok: true,
        cursor: {
          createdAt: "2026-12-06T02:00:00.000Z",
          id: SAMPLE_REVIEW_ID,
        },
      },
    );
  });

  it("round-trips microsecond precision unchanged", () => {
    const createdAt = "2026-12-06T02:00:00.123456+00:00";
    assert.deepEqual(
      parseReviewListCursor({ createdAt, id: SAMPLE_REVIEW_ID }),
      { ok: true, cursor: { createdAt, id: SAMPLE_REVIEW_ID } },
    );
  });

  it("rejects missing / invalid halves and loose Date.parse values", () => {
    assert.deepEqual(
      parseReviewListCursor({ createdAt: "", id: SAMPLE_REVIEW_ID }),
      { ok: false, reason: "invalid" },
    );
    assert.deepEqual(
      parseReviewListCursor({
        createdAt: "2026-12-06T02:00:00.000Z",
        id: "not-a-uuid",
      }),
      { ok: false, reason: "invalid" },
    );
    assert.deepEqual(
      parseReviewListCursor({
        createdAt: "not-a-date",
        id: SAMPLE_REVIEW_ID,
      }),
      { ok: false, reason: "invalid" },
    );
    assert.deepEqual(
      parseReviewListCursor({ createdAt: "2026", id: SAMPLE_REVIEW_ID }),
      { ok: false, reason: "invalid" },
    );
    assert.deepEqual(
      parseReviewListCursor({ createdAt: "Dec 5", id: SAMPLE_REVIEW_ID }),
      { ok: false, reason: "invalid" },
    );
  });
});

describe("takeReviewListPage", () => {
  it("detects hasMore from a limit+1 fetch and builds nextCursor", () => {
    const rows = Array.from({ length: CAMPGROUND_REVIEWS_PAGE_LIMIT + 1 }, (_, i) => ({
      id: i === CAMPGROUND_REVIEWS_PAGE_LIMIT
        ? SAMPLE_REVIEW_ID_2
        : `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`,
      createdAt: `2026-12-06T02:00:${String(59 - (i % 60)).padStart(2, "0")}.000Z`,
    }));
    const page = takeReviewListPage(rows);
    assert.equal(page.reviews.length, CAMPGROUND_REVIEWS_PAGE_LIMIT);
    assert.equal(page.hasMore, true);
    assert.deepEqual(page.nextCursor, {
      createdAt: page.reviews[CAMPGROUND_REVIEWS_PAGE_LIMIT - 1]!.createdAt,
      id: page.reviews[CAMPGROUND_REVIEWS_PAGE_LIMIT - 1]!.id,
    });
  });

  it("returns hasMore false at exactly the page limit", () => {
    const rows = Array.from({ length: CAMPGROUND_REVIEWS_PAGE_LIMIT }, (_, i) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`,
      createdAt: `2026-12-06T01:00:${String(i % 60).padStart(2, "0")}.000Z`,
    }));
    const page = takeReviewListPage(rows);
    assert.equal(page.reviews.length, CAMPGROUND_REVIEWS_PAGE_LIMIT);
    assert.equal(page.hasMore, false);
    assert.equal(page.nextCursor, null);
  });

  it("returns hasMore false when under the page limit", () => {
    const rows = [
      { id: SAMPLE_REVIEW_ID, createdAt: "2026-12-06T02:00:00.000Z" },
      { id: SAMPLE_REVIEW_ID_2, createdAt: "2026-12-05T02:00:00.000Z" },
    ];
    const page = takeReviewListPage(rows, 50);
    assert.equal(page.hasMore, false);
    assert.equal(page.nextCursor, null);
    assert.equal(page.reviews.length, 2);
  });

  it("builds nextCursor from the last id when createdAt ties", () => {
    const sameTs = "2026-12-06T02:00:00.123456Z";
    const idHi = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const idLo = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    // Newest-first: higher id first when created_at ties (id DESC).
    const rows = [
      { id: idHi, createdAt: sameTs },
      { id: idLo, createdAt: sameTs },
      { id: SAMPLE_REVIEW_ID, createdAt: sameTs },
    ];
    const page = takeReviewListPage(rows, 2);
    assert.equal(page.hasMore, true);
    assert.deepEqual(page.nextCursor, { createdAt: sameTs, id: idLo });
  });
});

describe("parseReviewOwnerReply", () => {
  it("treats empty / whitespace / NBSP-only / ZWSP-only as null (clear reply)", () => {
    assert.deepEqual(parseReviewOwnerReply(null), { ok: true, reply: null });
    assert.deepEqual(parseReviewOwnerReply(""), { ok: true, reply: null });
    assert.deepEqual(parseReviewOwnerReply("   \n"), { ok: true, reply: null });
    assert.deepEqual(parseReviewOwnerReply("\u00A0\u00A0"), {
      ok: true,
      reply: null,
    });
    assert.deepEqual(parseReviewOwnerReply("\u200B\u2060\uFEFF"), {
      ok: true,
      reply: null,
    });
  });

  it("folds Unicode spaces and strips ZWSP/WJ/BOM; keeps ZWJ/ZWNJ", () => {
    assert.deepEqual(parseReviewOwnerReply("Thanks\u00A0guest\u200B!"), {
      ok: true,
      reply: "Thanks guest!",
    });
    // Family emoji uses ZWJ (U+200D) between code points.
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    assert.deepEqual(parseReviewOwnerReply(`${family} Thanks!`), {
      ok: true,
      reply: `${family} Thanks!`,
    });
    // ZWNJ kept for scripts that need it.
    assert.deepEqual(parseReviewOwnerReply("a\u200Cb"), {
      ok: true,
      reply: "a\u200Cb",
    });
  });

  it("treats ZWJ/ZWNJ-only as null (no invisible public reply)", () => {
    assert.deepEqual(parseReviewOwnerReply("\u200D"), {
      ok: true,
      reply: null,
    });
    assert.deepEqual(parseReviewOwnerReply("\u200C\u200D"), {
      ok: true,
      reply: null,
    });
  });

  it("accepts a normalized reply", () => {
    assert.deepEqual(parseReviewOwnerReply("Thanks for visiting!\nCome again"), {
      ok: true,
      reply: "Thanks for visiting!\nCome again",
    });
  });

  it("uses its own max (not body alias)", () => {
    assert.equal(REVIEW_OWNER_REPLY_MAX_LENGTH, 2000);
    assert.deepEqual(
      parseReviewOwnerReply("a".repeat(REVIEW_OWNER_REPLY_MAX_LENGTH + 1)),
      { ok: false, reason: "too_long" },
    );
    assert.deepEqual(parseReviewOwnerReply(12), {
      ok: false,
      reason: "invalid",
    });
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
