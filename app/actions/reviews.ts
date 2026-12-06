"use server";

import { canModerateCampgroundReviews } from "@/data/reviews/can-moderate-campground-reviews";
import { loadMoreCampgroundReviews } from "@/data/reviews/get-campground-reviews";
import type { CampgroundReview } from "@/entities/campground-review";
import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseReviewBody,
  parseReviewFlagReason,
  parseReviewHideReason,
  parseReviewOwnerReply,
  parseReviewRating,
  planCampgroundReviewUpdate,
  type CampgroundReviewsPage,
} from "@/lib/campground-reviews";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requireSupportAdmin } from "@/lib/supabase/require-support-admin";
import { createClient } from "@/lib/supabase/server";
import type { PostgrestError } from "@supabase/supabase-js";

export type CreateCampgroundReviewInput = {
  campgroundId: string;
  bookingId: string;
  rating: unknown;
  body?: unknown;
};

export type UpdateCampgroundReviewInput = {
  reviewId: string;
  rating: unknown;
  body?: unknown;
};

export type LoadMoreCampgroundReviewsInput = {
  campgroundId: string;
  afterCreatedAt: unknown;
  afterId: unknown;
  /** Moderators: continue on table path so hidden rows stay reachable (#115). */
  includeModeratorHidden?: unknown;
};

function revalidateReviewPages(campgroundId: string) {
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
}

function mapReviewWriteError(
  error: PostgrestError,
  opts?: { forUpdate?: boolean },
): ActionResult<never> {
  if (error.code === "23505") {
    return mapPostgrestError(error, { field: "booking_id" });
  }
  if (
    opts?.forUpdate &&
    error.code === "U0005" &&
    typeof error.details === "string" &&
    error.details.trim() === "not_confirmed"
  ) {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_REVIEW_EDIT_BLOCKED,
    });
  }
  // U0005 → DB_REVIEW_NOT_ELIGIBLE, or DB_REVIEW_OWN_PARK when
  // details = owner_self_review (postgrestErrorCode in db-utils).
  return mapPostgrestError(error);
}

/**
 * Create a guest review for a confirmed past stay at a park (L2).
 * Eligibility is enforced in SQL (`campground_reviews_before_write`).
 */
export async function createCampgroundReviewAction(
  input: CreateCampgroundReviewInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "rating",
      });
    }

    const campgroundId =
      typeof input.campgroundId === "string" ? input.campgroundId.trim() : "";
    const bookingId =
      typeof input.bookingId === "string" ? input.bookingId.trim() : "";

    if (!isUuid(campgroundId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground_id",
      });
    }
    if (!isUuid(bookingId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "booking_id",
      });
    }

    const ratingParsed = parseReviewRating(input.rating);
    if (!ratingParsed.ok) {
      return resultError(
        ratingParsed.reason === "missing"
          ? CommonErrorCode.COMMON_MISSING_FIELD
          : CommonErrorCode.COMMON_INVALID_FIELD,
        { field: "rating" },
      );
    }

    const bodyParsed = parseReviewBody(input.body);
    if (!bodyParsed.ok) {
      return resultError(
        bodyParsed.reason === "too_long"
          ? CommonErrorCode.COMMON_FIELD_TOO_LONG
          : CommonErrorCode.COMMON_INVALID_FIELD,
        { field: "body" },
      );
    }

    const { data, error } = await supabase
      .from("campground_reviews")
      .insert({
        // Trigger derives campground_id from the booking; still sent for
        // revalidation after a successful write.
        campground_id: campgroundId,
        booking_id: bookingId,
        rating: ratingParsed.rating,
        body: bodyParsed.body,
      })
      .select("id, campground_id")
      .single();

    if (error) {
      const mapped = mapReviewWriteError(error);
      return redirectIfAccountDeleted(mapped);
    }

    const row = data as { id: string; campground_id: string };
    // Prefer DB-derived campground_id so a mismatched client id cannot
    // revalidate the wrong page.
    revalidateReviewPages(row.campground_id || campgroundId);
    return resultSuccess({ id: row.id });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

/**
 * Next page of reviews for a park (keyset on created_at, id).
 * Does not revalidate — append-only client list (#103 pagination).
 * Client `includeModeratorHidden` is a hint; the server re-checks
 * `canModerateCampgroundReviews` before using the table path (#115).
 */
export async function loadMoreCampgroundReviewsAction(
  input: LoadMoreCampgroundReviewsInput,
): Promise<
  ActionResult<CampgroundReviewsPage & { reviews: CampgroundReview[] }>
> {
  try {
    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground_id",
      });
    }

    const campgroundId =
      typeof input.campgroundId === "string" ? input.campgroundId.trim() : "";
    if (!isUuid(campgroundId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campground_id",
      });
    }

    let includeModeratorHidden = false;
    if (input.includeModeratorHidden === true) {
      const moderate = await canModerateCampgroundReviews(campgroundId);
      includeModeratorHidden =
        moderate.success && moderate.data === true;
    }

    return await loadMoreCampgroundReviews(
      campgroundId,
      {
        createdAt: input.afterCreatedAt,
        id: input.afterId,
      },
      undefined,
      { includeModeratorHidden },
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

/**
 * Update the caller's own review (rating/body). Malformed id fails — never
 * falls back to insert. Uses update_own RLS; edited_at is trigger-owned (#103).
 */
export async function updateCampgroundReviewAction(
  input: UpdateCampgroundReviewInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const plan = planCampgroundReviewUpdate({
      reviewId: input.reviewId,
      rating: input.rating,
      body: input.body,
      userId: user.id,
    });

    if (plan.kind === "reject") {
      switch (plan.reason) {
        case "invalid_id":
          return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
            field: "review_id",
          });
        case "unauthenticated":
          return resultError(DbErrorCode.DB_SESSION_EXPIRED);
        case "rating_missing":
          return resultError(CommonErrorCode.COMMON_MISSING_FIELD, {
            field: "rating",
          });
        case "rating_invalid":
          return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
            field: "rating",
          });
        case "body_too_long":
          return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG, {
            field: "body",
          });
        case "body_invalid":
          return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
            field: "body",
          });
      }
    }

    const { data, error } = await supabase
      .from("campground_reviews")
      .update({
        rating: plan.rating,
        body: plan.body,
      })
      .eq("id", plan.reviewId)
      .select("id, campground_id")
      .maybeSingle();

    if (error) {
      const mapped = mapReviewWriteError(error, { forUpdate: true });
      return redirectIfAccountDeleted(mapped);
    }

    if (!data) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const row = data as { id: string; campground_id: string };
    revalidateReviewPages(row.campground_id);
    return resultSuccess({ id: row.id });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export type FlagCampgroundReviewInput = {
  reviewId: string;
  reason: unknown;
};

/**
 * Flag a public review (signed-in). One flag per user per review; rate-limited
 * in SQL (#103).
 */
export async function flagCampgroundReviewAction(
  input: FlagCampgroundReviewInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const reviewId =
      typeof input.reviewId === "string" ? input.reviewId.trim() : "";
    if (!isUuid(reviewId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const reasonParsed = parseReviewFlagReason(input.reason);
    if (!reasonParsed.ok) {
      return resultError(
        reasonParsed.reason === "missing"
          ? CommonErrorCode.COMMON_MISSING_FIELD
          : reasonParsed.reason === "too_long"
            ? CommonErrorCode.COMMON_FIELD_TOO_LONG
            : CommonErrorCode.COMMON_INVALID_FIELD,
        { field: "reason" },
      );
    }

    const { data, error } = await supabase.rpc("flag_campground_review", {
      p_review_id: reviewId,
      p_reason: reasonParsed.reason,
    });

    if (error) {
      // Already flagged (unique) → treat as success so UI shows flagged state.
      if (error.code === "23505") {
        return resultSuccess({ id: reviewId });
      }
      const mapped = mapPostgrestError(error);
      return redirectIfAccountDeleted(mapped);
    }

    if (typeof data !== "string" || !isUuid(data)) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    // No revalidate — flag is not publicly visible; client updates local state.
    return resultSuccess({ id: data });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export type SetCampgroundReviewHiddenInput = {
  reviewId: string;
  hide: boolean;
  reason?: unknown;
};

/**
 * Hide/unhide a review (park owner / admin / platform_admin). Audit fields set
 * in SQL via `set_campground_review_hidden` (#103).
 */
export async function setCampgroundReviewHiddenAction(
  input: SetCampgroundReviewHiddenInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const reviewId =
      typeof input.reviewId === "string" ? input.reviewId.trim() : "";
    if (!isUuid(reviewId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    if (typeof input.hide !== "boolean") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "hide",
      });
    }

    let hideReason: string | null = null;
    if (input.hide) {
      const reasonParsed = parseReviewHideReason(input.reason);
      if (!reasonParsed.ok) {
        return resultError(
          reasonParsed.reason === "missing"
            ? CommonErrorCode.COMMON_MISSING_FIELD
            : reasonParsed.reason === "too_long"
              ? CommonErrorCode.COMMON_FIELD_TOO_LONG
              : CommonErrorCode.COMMON_INVALID_FIELD,
          { field: "reason" },
        );
      }
      hideReason = reasonParsed.reason;
    }

    const { data, error } = await supabase.rpc("set_campground_review_hidden", {
      p_review_id: reviewId,
      p_hide: input.hide,
      p_reason: input.hide ? hideReason : null,
    });

    if (error) {
      if (error.code === "P0002") {
        return resultError(DbErrorCode.DB_NOT_FOUND);
      }
      const mapped = mapPostgrestError(error);
      return redirectIfAccountDeleted(mapped);
    }

    if (typeof data !== "string" || !isUuid(data)) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    const { data: reviewRow } = await supabase
      .from("campground_reviews")
      .select("campground_id")
      .eq("id", reviewId)
      .maybeSingle();
    const campgroundId = (reviewRow as { campground_id?: string } | null)
      ?.campground_id;
    if (campgroundId && isUuid(campgroundId)) {
      revalidateReviewPages(campgroundId);
    }

    revalidateLocalizedPath(routes.platformAdmin.flaggedReviews());

    return resultSuccess({ id: data });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export type DismissCampgroundReviewFlagsInput = {
  reviewId: string;
};

/**
 * Dismiss open flags for a review (admin / platform_admin queue — L2.4).
 * Does not change hidden_at.
 */
export async function dismissCampgroundReviewFlagsAction(
  input: DismissCampgroundReviewFlagsInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const auth = await requireSupportAdmin();
    if (!auth.success) {
      return auth;
    }

    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const reviewId =
      typeof input.reviewId === "string" ? input.reviewId.trim() : "";
    if (!isUuid(reviewId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "dismiss_campground_review_flags",
      { p_review_id: reviewId },
    );

    if (error) {
      if (error.code === "P0002") {
        return resultError(DbErrorCode.DB_NOT_FOUND);
      }
      const mapped = mapPostgrestError(error);
      return redirectIfAccountDeleted(mapped);
    }

    if (typeof data !== "string" || !isUuid(data)) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateLocalizedPath(routes.platformAdmin.flaggedReviews());
    return resultSuccess({ id: data });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export type SetCampgroundReviewOwnerReplyInput = {
  reviewId: string;
  /** Null / empty clears the reply. */
  reply: unknown;
};

/**
 * Set or clear the one public owner reply on a review (park owner / admin /
 * platform_admin). Enforced in SQL via `set_campground_review_owner_reply`
 * (#103 L2.5).
 */
export async function setCampgroundReviewOwnerReplyAction(
  input: SetCampgroundReviewOwnerReplyInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    if (!input || typeof input !== "object") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const reviewId =
      typeof input.reviewId === "string" ? input.reviewId.trim() : "";
    if (!isUuid(reviewId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "review_id",
      });
    }

    const replyParsed = parseReviewOwnerReply(input.reply);
    if (!replyParsed.ok) {
      return resultError(
        replyParsed.reason === "too_long"
          ? CommonErrorCode.COMMON_FIELD_TOO_LONG
          : CommonErrorCode.COMMON_INVALID_FIELD,
        { field: "owner_reply" },
      );
    }

    const { data, error } = await supabase.rpc(
      "set_campground_review_owner_reply",
      {
        p_review_id: reviewId,
        p_reply: replyParsed.reply,
      },
    );

    if (error) {
      if (error.code === "P0002") {
        return resultError(DbErrorCode.DB_NOT_FOUND);
      }
      // Owner-facing copy — not guest DB_REVIEW_NOT_ELIGIBLE / EDIT_BLOCKED.
      if (
        error.code === "U0005" &&
        typeof error.details === "string" &&
        error.details.trim() === "not_confirmed"
      ) {
        return mapPostgrestError(error, undefined, {
          errorCode: DbErrorCode.DB_REVIEW_REPLY_NOT_AVAILABLE,
        });
      }
      const mapped = mapPostgrestError(error);
      return redirectIfAccountDeleted(mapped);
    }

    // RETURNS TABLE (id, campground_id) → array of one row.
    const rows = (Array.isArray(data) ? data : data != null ? [data] : []) as {
      id?: string;
      campground_id?: string;
    }[];
    const row = rows[0];
    if (
      !row ||
      typeof row.id !== "string" ||
      !isUuid(row.id) ||
      typeof row.campground_id !== "string" ||
      !isUuid(row.campground_id)
    ) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateReviewPages(row.campground_id);
    return resultSuccess({ id: row.id });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
