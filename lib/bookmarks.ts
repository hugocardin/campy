/**
 * Pure helpers for campground bookmark write planning (B6 / #100 review).
 */

/** Normalize client intent: only exact boolean true/false. */
export function parseBookmarkIntent(bookmarked: unknown): boolean | null {
  if (bookmarked === true) return true;
  if (bookmarked === false) return false;
  return null;
}

export type BookmarkWriteRejectReason =
  | "invalid_id"
  | "invalid_intent"
  | "unauthenticated"
  | "park_inactive";

export type BookmarkWritePlan =
  | { kind: "delete"; userId: string }
  | { kind: "upsert"; userId: string }
  | { kind: "reject"; reason: BookmarkWriteRejectReason };

/**
 * Decide the bookmark write after auth + intent are known.
 * - Unsave (`intent: false`): always `delete` (no active-park gate).
 * - Save (`intent: true`): `upsert` only when `parkActive`; else `park_inactive`.
 * Successful plans carry `userId` so callers need no `user!` assertion.
 */
export function planBookmarkWrite(input: {
  campgroundIdValid: boolean;
  /** From `parseBookmarkIntent` — null rejects. */
  intent: boolean | null;
  /** Signed-in user id, or null when unauthenticated. */
  userId: string | null;
  /**
   * Whether the campground is guest-visible (`v_campgrounds`).
   * Ignored on unsave; required for save.
   */
  parkActive: boolean;
}): BookmarkWritePlan {
  if (!input.campgroundIdValid) {
    return { kind: "reject", reason: "invalid_id" };
  }
  if (input.intent == null) {
    return { kind: "reject", reason: "invalid_intent" };
  }
  if (!input.userId) {
    return { kind: "reject", reason: "unauthenticated" };
  }
  if (!input.intent) {
    return { kind: "delete", userId: input.userId };
  }
  if (!input.parkActive) {
    return { kind: "reject", reason: "park_inactive" };
  }
  return { kind: "upsert", userId: input.userId };
}
