/**
 * Guest campground review helpers (L2).
 * Keep bounds in sync with
 * `supabase/migrations/20261206011300_campground_reviews.sql` +
 * follow-up review migrations (incl. `edited_at` / #103 edit UI +
 * `list_public_campground_reviews` pagination + flag/hide moderation +
 * owner_reply L2.5).
 */

import { canadianIntlLocale } from "@/lib/format-locale";
import { isUuid } from "@/lib/is-uuid";

export const REVIEW_RATING_MIN = 1;
export const REVIEW_RATING_MAX = 5;
export const REVIEW_BODY_MAX_LENGTH = 2000;

/** Flag / hide reason bounds — keep in sync with SQL CHECKs (#103). */
export const REVIEW_FLAG_REASON_MAX_LENGTH = 500;
export const REVIEW_HIDE_REASON_MAX_LENGTH = 500;

/**
 * Owner reply body max — keep in sync with campground_reviews_owner_reply_chk
 * (literal 2000 in SQL; not aliased to body max).
 */
export const REVIEW_OWNER_REPLY_MAX_LENGTH = 2000;

/** Page size for the guest campground detail review list (#103 pagination). */
export const CAMPGROUND_REVIEWS_PAGE_LIMIT = 50;

/**
 * Max rows the list RPC may return (page size + 1 for hasMore detection).
 * Keep in sync with `list_public_campground_reviews` p_limit upper bound
 * (raises 22023 above this — no silent clamp).
 */
export const CAMPGROUND_REVIEWS_RPC_LIMIT_MAX =
  CAMPGROUND_REVIEWS_PAGE_LIMIT + 1;

/**
 * ISO-8601 timestamptz as returned by PostgREST (preserves µs; do not round).
 * Examples: `2026-12-06T02:00:00.123456Z`, `...+00:00`, `...-08:00`.
 */
const REVIEW_LIST_CURSOR_CREATED_AT_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})$/;

/** Keyset cursor for public review list (created_at DESC, id DESC). */
export type ReviewListCursor = {
  createdAt: string;
  id: string;
};

export type CampgroundReviewsPage = {
  reviews: CampgroundReviewLike[];
  hasMore: boolean;
  /** Cursor for the next page (last row of this page), when hasMore. */
  nextCursor: ReviewListCursor | null;
};

/** Minimal row shape for pagination helpers (avoids entity import cycles). */
export type CampgroundReviewLike = {
  id: string;
  createdAt: string;
};

export type ParseReviewListCursorResult =
  | { ok: true; cursor: ReviewListCursor }
  | { ok: false; reason: "invalid" };

/**
 * Clamp a requested page size to 1..{@link CAMPGROUND_REVIEWS_PAGE_LIMIT}.
 * Non-finite → default page size.
 */
export function clampReviewPageLimit(limit: unknown): number {
  const n =
    typeof limit === "number"
      ? limit
      : typeof limit === "string" && limit.trim() !== ""
        ? Number(limit)
        : Number.NaN;
  if (!Number.isFinite(n)) {
    return CAMPGROUND_REVIEWS_PAGE_LIMIT;
  }
  const floored = Math.floor(n);
  if (floored < 1) {
    return 1;
  }
  return Math.min(floored, CAMPGROUND_REVIEWS_PAGE_LIMIT);
}

/**
 * Validate a keyset cursor. Both createdAt (ISO timestamptz string) and id
 * (uuid) required together. Passes fractional seconds through unchanged.
 */
export function parseReviewListCursor(input: {
  createdAt: unknown;
  id: unknown;
}): ParseReviewListCursorResult {
  const createdAt =
    typeof input.createdAt === "string" ? input.createdAt.trim() : "";
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!createdAt || !isUuid(id)) {
    return { ok: false, reason: "invalid" };
  }
  if (!REVIEW_LIST_CURSOR_CREATED_AT_RE.test(createdAt)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, cursor: { createdAt, id } };
}

/**
 * Slice a limit+1 fetch into a page + hasMore + next cursor.
 * Expects rows already ordered newest-first (created_at DESC, id DESC).
 */
export function takeReviewListPage<T extends CampgroundReviewLike>(
  rows: T[],
  pageLimit = CAMPGROUND_REVIEWS_PAGE_LIMIT,
): CampgroundReviewsPage & { reviews: T[] } {
  const limit = clampReviewPageLimit(pageLimit);
  const hasMore = rows.length > limit;
  const reviews = hasMore ? rows.slice(0, limit) : rows;
  const last = reviews[reviews.length - 1];
  return {
    reviews,
    hasMore,
    nextCursor:
      hasMore && last
        ? { createdAt: last.createdAt, id: last.id }
        : null,
  };
}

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

export type NormalizeReviewTextOk = { ok: true; text: string | null };
export type NormalizeReviewTextErr = {
  ok: false;
  reason: "too_long" | "invalid";
};
export type NormalizeReviewTextResult =
  | NormalizeReviewTextOk
  | NormalizeReviewTextErr;

export type NormalizeReviewTextOptions = {
  /**
   * Owner-reply path only: fold Unicode Zs / line separators into ASCII space
   * and strip zero-width / BOM before emptiness / length checks.
   * Guest body must leave typography intact (no rewrite).
   */
  foldUnicodeSpaces?: boolean;
};

/**
 * Shared text normalize for guest body / owner reply.
 * CRLF→LF; strip controls (keep LF); collapse runs of ASCII spaces/tabs per
 * line; trim; empty → null. Each caller passes its own {@link max}
 * (do not couple body/reply limits).
 *
 * Pass `{ foldUnicodeSpaces: true }` for owner reply (matches SQL
 * `_campy_normalize_owner_reply`). Guest body omits that option so NBSP and
 * similar stay in stored text; JS `.trim()` still treats them as empty.
 */
export function normalizeReviewText(
  value: unknown,
  max: number,
  options: NormalizeReviewTextOptions = {},
): NormalizeReviewTextResult {
  if (value === null || value === undefined) {
    return { ok: true, text: null };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: "invalid" };
  }

  let normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  normalized = normalized
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\t/g, " ");
  if (options.foldUnicodeSpaces) {
    // Match SQL _campy_normalize_owner_reply: Unicode-space fold + strip
    // ZWSP/WJ/BOM only (keep ZWNJ U+200C / ZWJ U+200D for emoji / scripts).
    normalized = normalized
      .replace(/[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g, " ")
      .replace(/[\u200B\u2060\uFEFF]/g, "");
  }
  normalized = normalized
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trimEnd())
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
    .trim();

  if (!normalized) {
    return { ok: true, text: null };
  }
  // Owner-reply: ZWJ/ZWNJ alone must not become an invisible public reply
  // (SQL visibility test strips the full ZW range for emptiness only).
  if (options.foldUnicodeSpaces) {
    if (normalized.replace(/[\u200B-\u200D\u2060\uFEFF\s]/g, "") === "") {
      return { ok: true, text: null };
    }
  } else if (!/[^\s]/.test(normalized)) {
    return { ok: true, text: null };
  }
  if (normalized.length > max) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, text: normalized };
}

/**
 * Normalize optional review body: keep newlines, strip other controls,
 * collapse runs of spaces/tabs (not newlines), trim, empty → null.
 * Does not fold Unicode spaces into ASCII (preserves guest typography).
 * Rejects when still over {@link REVIEW_BODY_MAX_LENGTH} after normalize.
 */
export function parseReviewBody(value: unknown): ParseReviewBodyResult {
  const normalized = normalizeReviewText(value, REVIEW_BODY_MAX_LENGTH);
  if (!normalized.ok) {
    return normalized;
  }
  return { ok: true, body: normalized.text };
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
    fmt = new Intl.NumberFormat(canadianIntlLocale(locale), {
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
 * Required hide reason (1–{@link REVIEW_HIDE_REASON_MAX_LENGTH}).
 * Same normalization as {@link parseReviewFlagReason} (#117 — no empty hide).
 */
export function parseReviewHideReason(value: unknown): ParseReviewReasonResult {
  const parsed = parseReviewFlagReason(value);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.reason.length > REVIEW_HIDE_REASON_MAX_LENGTH) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, reason: parsed.reason };
}

/** Hard cap for support-admin open-flag groups (keep in sync with SQL default). */
export const OPEN_FLAGGED_REVIEWS_PAGE_LIMIT = 50;

/** Max actioned report rows returned as hide context (keep in sync with SQL). */
export const OPEN_FLAGGED_CONTEXT_LIMIT = 20;

export type ParseReviewOwnerReplyOk = { ok: true; reply: string | null };
export type ParseReviewOwnerReplyResult =
  | ParseReviewOwnerReplyOk
  | ParseReviewBodyErr;

/**
 * Normalize optional owner reply. Empty / Unicode-space-only / ZW-only → null
 * (clears). Folds Unicode spaces + strips ZW/BOM (SQL
 * `_campy_normalize_owner_reply`). Max {@link REVIEW_OWNER_REPLY_MAX_LENGTH}
 * — keep in sync with SQL CHECK (#103 L2.5 / #118).
 */
export function parseReviewOwnerReply(
  value: unknown,
): ParseReviewOwnerReplyResult {
  const normalized = normalizeReviewText(value, REVIEW_OWNER_REPLY_MAX_LENGTH, {
    foldUnicodeSpaces: true,
  });
  if (!normalized.ok) {
    return normalized;
  }
  return { ok: true, reply: normalized.text };
}
