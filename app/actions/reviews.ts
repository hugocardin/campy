"use server";

import { loadMoreCampgroundReviews } from "@/data/reviews/get-campground-reviews";
import type { CampgroundReview } from "@/entities/campground-review";
import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseReviewBody,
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
 * Next page of public reviews for a park (keyset on created_at, id).
 * Does not revalidate — append-only client list (#103 pagination).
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

    return await loadMoreCampgroundReviews(campgroundId, {
      createdAt: input.afterCreatedAt,
      id: input.afterId,
    });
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
