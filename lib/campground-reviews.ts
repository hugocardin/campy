/**
 * Guest campground review helpers (L2).
 * Keep bounds in sync with
 * `supabase/migrations/20261206011300_campground_reviews.sql`.
 */

export const REVIEW_RATING_MIN = 1;
export const REVIEW_RATING_MAX = 5;
export const REVIEW_BODY_MAX_LENGTH = 2000;

/** Max reviews listed on the guest campground detail page. */
export const CAMPGROUND_REVIEWS_PAGE_LIMIT = 50;

export type ParseReviewRatingOk = { ok: true; rating: number };
export type ParseReviewRatingErr = {
  ok: false;
  reason: "missing" | "invalid";
};
export type ParseReviewRatingResult =
  | ParseReviewRatingOk
  | ParseReviewRatingErr;

export type ParseReviewBodyOk = { ok: true; body: string | null };
export type ParseReviewBodyErr = {
  ok: false;
  reason: "too_long" | "invalid";
};
export type ParseReviewBodyResult = ParseReviewBodyOk | ParseReviewBodyErr;

/**
 * Coerce a guest rating to an integer 1–5.
 * Accepts number or numeric string; rejects floats / out of range.
 */
export function parseReviewRating(value: unknown): ParseReviewRatingResult {
  if (value === null || value === undefined || value === "") {
    return { ok: false, reason: "missing" };
  }

  let n: number;
  if (typeof value === "number") {
    n = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, reason: "invalid" };
    }
    n = Number(trimmed);
  } else {
    return { ok: false, reason: "invalid" };
  }

  if (!Number.isInteger(n) || n < REVIEW_RATING_MIN || n > REVIEW_RATING_MAX) {
    return { ok: false, reason: "invalid" };
  }

  return { ok: true, rating: n };
}

/**
 * Normalize optional review body: trim, strip controls, empty → null.
 * Rejects when still over {@link REVIEW_BODY_MAX_LENGTH} after trim.
 */
export function parseReviewBody(value: unknown): ParseReviewBodyResult {
  if (value === null || value === undefined) {
    return { ok: true, body: null };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: "invalid" };
  }

  const trimmed = value
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!trimmed) {
    return { ok: true, body: null };
  }
  if (trimmed.length > REVIEW_BODY_MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, body: trimmed };
}

/** Format average for guest UI (one decimal when fractional). */
export function formatAverageRating(
  average: number | null | undefined,
): string | null {
  if (average == null || !Number.isFinite(average)) return null;
  const rounded = Math.round(average * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
