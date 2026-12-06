/**
 * Guest campground review helpers (L2).
 * Keep bounds in sync with
 * `supabase/migrations/20261206011300_campground_reviews.sql` +
 * follow-up review migrations (incl. `edited_at` / #103 edit UI).
 */

import { isUuid } from "@/lib/is-uuid";

export const REVIEW_RATING_MIN = 1;
export const REVIEW_RATING_MAX = 5;
export const REVIEW_BODY_MAX_LENGTH = 2000;

/** Flag / hide reason bounds — keep in sync with SQL CHECKs (#103). */
export const REVIEW_FLAG_REASON_MAX_LENGTH = 500;
export const REVIEW_HIDE_REASON_MAX_LENGTH = 500;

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
 * Normalize optional review body: keep newlines, strip other controls,
 * collapse runs of spaces/tabs (not newlines), trim, empty → null.
 * Rejects when still over {@link REVIEW_BODY_MAX_LENGTH} after normalize.
 */
export function parseReviewBody(value: unknown): ParseReviewBodyResult {
  if (value === null || value === undefined) {
    return { ok: true, body: null };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: "invalid" };
  }

  // Normalize CRLF/CR → LF first so length + CHECK stay consistent with SQL.
  let normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // Strip controls except LF (\n = U+000A). Keep tabs → space.
  normalized = normalized
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\t/g, " ");
  // Collapse horizontal whitespace per line; keep newlines; trim ends.
  normalized = normalized
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
    .trim();

  if (!normalized) {
    return { ok: true, body: null };
  }
  if (normalized.length > REVIEW_BODY_MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, body: normalized };
}

/** Round average to one decimal; format with locale `Intl.NumberFormat`. */
export function roundAverageRating(
  average: number | null | undefined,
): number | null {
  if (average == null || !Number.isFinite(average)) return null;
  return Math.round(average * 10) / 10;
}

const averageRatingFormatters = new Map<string, Intl.NumberFormat>();

/**
 * Format a rounded average for display (one decimal, e.g. "5.0" / "4.5").
 * Memoizes `Intl.NumberFormat` per locale.
 */
export function formatAverageRating(locale: string, average: number): string {
  let fmt = averageRatingFormatters.get(locale);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    });
    averageRatingFormatters.set(locale, fmt);
  }
  return fmt.format(average);
}

/**
 * Whether guest UI should show the average + review-count line.
 * Requires a finite average and a positive review count.
 */
export function shouldShowReviewSummary(
  averageRating: number | null | undefined,
  reviewCount: number | null | undefined,
): boolean {
  return (
    roundAverageRating(averageRating) != null && (reviewCount ?? 0) > 0
  );
}

export type CampgroundReviewUpdateRejectReason =
  | "invalid_id"
  | "unauthenticated"
  | "rating_missing"
  | "rating_invalid"
  | "body_too_long"
  | "body_invalid";

export type CampgroundReviewUpdatePlan =
  | {
      kind: "update";
      reviewId: string;
      rating: number;
      body: string | null;
    }
  | { kind: "reject"; reason: CampgroundReviewUpdateRejectReason };

/**
 * Plan a guest review UPDATE. Malformed review id → reject (never insert).
 * Editing stays open forever; eligibility is enforced in SQL (#103).
 */
export function planCampgroundReviewUpdate(input: {
  reviewId: unknown;
  rating: unknown;
  body: unknown;
  userId: string | null;
}): CampgroundReviewUpdatePlan {
  // Auth before id — matches updateCampgroundReviewAction (session first).
  if (!input.userId) {
    return { kind: "reject", reason: "unauthenticated" };
  }

  const reviewId =
    typeof input.reviewId === "string" ? input.reviewId.trim() : "";
  if (!isUuid(reviewId)) {
    return { kind: "reject", reason: "invalid_id" };
  }

  const ratingParsed = parseReviewRating(input.rating);
  if (!ratingParsed.ok) {
    return {
      kind: "reject",
      reason:
        ratingParsed.reason === "missing" ? "rating_missing" : "rating_invalid",
    };
  }

  const bodyParsed = parseReviewBody(input.body);
  if (!bodyParsed.ok) {
    return {
      kind: "reject",
      reason:
        bodyParsed.reason === "too_long" ? "body_too_long" : "body_invalid",
    };
  }

  return {
    kind: "update",
    reviewId,
    rating: ratingParsed.rating,
    body: bodyParsed.body,
  };
}

export type ParseReviewReasonOk = { ok: true; reason: string };
export type ParseReviewReasonErr = {
  ok: false;
  reason: "missing" | "too_long" | "invalid";
};
export type ParseReviewReasonResult =
  | ParseReviewReasonOk
  | ParseReviewReasonErr;

/**
 * Normalize a required flag reason (1–{@link REVIEW_FLAG_REASON_MAX_LENGTH}).
 * Same newline / control rules as review body; empty after trim → missing.
 */
export function parseReviewFlagReason(value: unknown): ParseReviewReasonResult {
  if (value === null || value === undefined) {
    return { ok: false, reason: "missing" };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: "invalid" };
  }

  let normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  normalized = normalized
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\t/g, " ");
  normalized = normalized
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
    .trim();

  if (!normalized) {
    return { ok: false, reason: "missing" };
  }
  if (normalized.length > REVIEW_FLAG_REASON_MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, reason: normalized };
}

/**
 * Optional hide reason (null when empty). Same bounds as flag reason.
 */
export function parseReviewHideReason(
  value: unknown,
): { ok: true; reason: string | null } | ParseReviewReasonErr {
  if (value === null || value === undefined || value === "") {
    return { ok: true, reason: null };
  }
  const parsed = parseReviewFlagReason(value);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.reason.length > REVIEW_HIDE_REASON_MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, reason: parsed.reason };
}
