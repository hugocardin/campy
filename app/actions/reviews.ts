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

export type CreateCampgroundReviewInput = {
  campgroundId: string;
  bookingId: string;
  rating: unknown;
  body?: unknown;
};

function revalidateReviewPages(campgroundId: string) {
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
}

function mapReviewWriteError(error: PostgrestError): ActionResult<never> {
  if (error.code === "23505") {
    return mapPostgrestError(error, { field: "booking_id" });
  }
  // U0005 → DB_REVIEW_NOT_ELIGIBLE via postgrestErrorCode in db-utils.
  return mapPostgrestError(error);
}

/**
 * Create a guest review for a confirmed past stay at a park (L2).
 * Eligibility is enforced in SQL (`campground_reviews_before_write`).
 * Edit UI deferred — insert-only from the product path (#102).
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

/** @deprecated Use {@link createCampgroundReviewAction}. */
export const upsertCampgroundReviewAction = createCampgroundReviewAction;
