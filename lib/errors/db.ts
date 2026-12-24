export const DbErrorCode = {
  // Most common & actionable
  DB_DUPLICATE_VALUE: "DB_DUPLICATE_VALUE",
  DB_INVALID_REFERENCE: "DB_INVALID_REFERENCE", // foreign key
  DB_NOT_NULL_VIOLATION: "DB_NOT_NULL_VIOLATION",
  DB_CHECK_VIOLATION: "DB_CHECK_VIOLATION",
  DB_NOT_FOUND: "DB_NOT_FOUND",

  // Auth / permission related
  DB_PERMISSION_DENIED: "DB_PERMISSION_DENIED",
  DB_SESSION_EXPIRED: "DB_SESSION_EXPIRED", // JWT expired etc.
  /** set_user_role / last-admin trigger refused demoting the last platform_admin (P0001). */
  DB_LAST_PLATFORM_ADMIN: "DB_LAST_PLATFORM_ADMIN",
  DB_RESOURCE_IN_USE: "DB_RESOURCE_IN_USE",
  /** Overlapping pending/confirmed booking (EXCLUDE 23P01). */
  DB_DATES_UNAVAILABLE: "DB_DATES_UNAVAILABLE",
  /**
   * Same-day turnover is off and the stay shares a checkout or arrival day
   * with another live booking (U0007).
   */
  DB_SAME_DAY_TURNOVER: "DB_SAME_DAY_TURNOVER",
  /** Overlapping site availability block (EXCLUDE 23P01 on site_availability_blocks_no_overlap). */
  DB_AVAILABILITY_BLOCK_OVERLAP: "DB_AVAILABILITY_BLOCK_OVERLAP",
  /** Active seasons on one campground cannot overlap (EXCLUDE 23P01). */
  DB_SEASON_OVERLAP: "DB_SEASON_OVERLAP",
  /** Rollover refused because the season renewal deadline has arrived (22023). */
  DB_SEASON_RENEWAL_DEADLINE_PASSED: "DB_SEASON_RENEWAL_DEADLINE_PASSED",
  /** Block overlaps pending/confirmed bookings (U0003). */
  DB_AVAILABILITY_BLOCK_HAS_BOOKINGS: "DB_AVAILABILITY_BLOCK_HAS_BOOKINGS",
  /** Soft-deleted profile cannot create/reattach bookings (U0001). */
  DB_ACCOUNT_DELETED: "DB_ACCOUNT_DELETED",
  /** Open pending hold cap exceeded (U0002). */
  DB_TOO_MANY_PENDING_HOLDS: "DB_TOO_MANY_PENDING_HOLDS",
  /** Review write refused — booking not eligible (U0005, L2). */
  DB_REVIEW_NOT_ELIGIBLE: "DB_REVIEW_NOT_ELIGIBLE",
  /** Review write refused — park owner cannot review own park (U0005 owner_self_review). */
  DB_REVIEW_OWN_PARK: "DB_REVIEW_OWN_PARK",
  /** Review UPDATE refused — booking no longer confirmed (U0005 not_confirmed). */
  DB_REVIEW_EDIT_BLOCKED: "DB_REVIEW_EDIT_BLOCKED",
  /**
   * Owner reply refused — booking no longer confirmed (U0005 not_confirmed on
   * set_campground_review_owner_reply). Owner-facing copy; not guest eligibility.
   */
  DB_REVIEW_REPLY_NOT_AVAILABLE: "DB_REVIEW_REPLY_NOT_AVAILABLE",
  /** Review flag refused — self / not public (U0005 self_flag | not_flaggable). */
  DB_REVIEW_FLAG_NOT_ALLOWED: "DB_REVIEW_FLAG_NOT_ALLOWED",
  /** Review flag rate limited (U0006 flag_rate_limited). */
  DB_REVIEW_FLAG_RATE_LIMITED: "DB_REVIEW_FLAG_RATE_LIMITED",
  /** Owner-hide audit append rate limited (U0006 hide_rate_limited). */
  DB_REVIEW_HIDE_RATE_LIMITED: "DB_REVIEW_HIDE_RATE_LIMITED",
  /** Owner tried to unhide a hide made by another moderator (42501). */
  DB_REVIEW_CANNOT_UNHIDE: "DB_REVIEW_CANNOT_UNHIDE",
  /** Non-elevated tried to unhide an elevated / demoted-admin hide (42501). */
  DB_REVIEW_CANNOT_UNHIDE_ELEVATED: "DB_REVIEW_CANNOT_UNHIDE_ELEVATED",
  /**
   * Owner tried to hide after an elevated unhide while the guest has not
   * edited the review content (42501 cannot_hide_elevated_unhide, L2.4a).
   */
  DB_REVIEW_CANNOT_HIDE_ELEVATED_UNHIDE: "DB_REVIEW_CANNOT_HIDE_ELEVATED_UNHIDE",

  // Fallbacks — values must match messages/*/errors.json keys (used by t_errors)
  DB_UNHANDLED_DATABASE_ERROR: "DB_UNHANDLED_DATABASE_ERROR",
  DB_CONNECTION_ERROR: "DB_CONNECTION_ERROR",
} as const;

export type DbErrorCodeType = (typeof DbErrorCode)[keyof typeof DbErrorCode];
