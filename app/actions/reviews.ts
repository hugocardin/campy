"use server";

import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseReviewBody,
  parseReviewRating,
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

export type UpsertCampgroundReviewInput = {
  campgroundId: string;
  bookingId: string;
  rating: unknown;
  body?: unknown;
  /** When set, update this review instead of inserting. */
  reviewId?: string | null;
};

function revalidateReviewPages(campgroundId: string) {
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
}

function mapReviewWriteError(error: PostgrestError): ActionResult<never> {
  if (error.code === "U0005") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_REVIEW_NOT_ELIGIBLE,
    });
  }
  if (error.code === "23505") {
    return mapPostgrestError(error, { field: "booking_id" });
  }
  return mapPostgrestError(error);
}

/**
 * Create or update a guest review for a confirmed past stay at a park (L2).
 * Eligibility is enforced in SQL (`campground_reviews_before_write`).
 */
export async function upsertCampgroundReviewAction(
  input: UpsertCampgroundReviewInput,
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
    const reviewIdRaw =
      typeof input.reviewId === "string" ? input.reviewId.trim() : "";
    const reviewId = reviewIdRaw && isUuid(reviewIdRaw) ? reviewIdRaw : null;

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

    if (reviewId) {
      const { data, error } = await supabase
        .from("campground_reviews")
        .update({
          rating: ratingParsed.rating,
          body: bodyParsed.body,
        })
        .eq("id", reviewId)
        .eq("user_id", user.id)
        .eq("booking_id", bookingId)
        .eq("campground_id", campgroundId)
        .select("id")
        .maybeSingle();

      if (error) {
        const mapped = mapReviewWriteError(error);
        return redirectIfAccountDeleted(mapped);
      }
      if (!data) {
        return resultError(DbErrorCode.DB_NOT_FOUND);
      }

      revalidateReviewPages(campgroundId);
      return resultSuccess({ id: (data as { id: string }).id });
    }

    const { data, error } = await supabase
      .from("campground_reviews")
      .insert({
        campground_id: campgroundId,
        booking_id: bookingId,
        rating: ratingParsed.rating,
        body: bodyParsed.body,
      })
      .select("id")
      .single();

    if (error) {
      const mapped = mapReviewWriteError(error);
      return redirectIfAccountDeleted(mapped);
    }

    revalidateReviewPages(campgroundId);
    return resultSuccess({ id: (data as { id: string }).id });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
