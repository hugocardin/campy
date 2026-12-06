/** Public guest review row (L2). Omits user_id / booking_id from the payload. */
export type CampgroundReview = {
  id: string;
  campgroundId: string;
  rating: number;
  body: string | null;
  /** First-name snapshot, or null → translated Guest in UI. */
  authorDisplayName: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Guest content-edit timestamp (trigger-owned). NULL = never edited.
   * Do not use updated_at for the "Edited" label (#103).
   */
  editedAt: string | null;
  /** Own-review loads only — used to hide uneditable edit forms. */
  bookingConfirmed?: boolean;
  /**
   * Non-null when hidden from public list. Guests only see null rows;
   * moderators may see hidden rows via RLS (#103).
   */
  hiddenAt?: string | null;
  /**
   * Moderators only — whether the caller may unhide this review (#115).
   * Owners: only hides they made; admin/platform_admin: any.
   */
  canUnhide?: boolean;
  /**
   * Moderators only — elevated-approval / keep-visible gate for Hide
   * (#103/#126). UI contract (`!== false`): `undefined` = unknown → show
   * Hide (fail soft / public path); `false` = blocked by stamp; `true` =
   * not blocked by stamp (submit may still hit hide_rate_limited). Hidden
   * rows are set `false` on the moderator path.
   */
  canHide?: boolean;
  /** One public park response (null = none). Guest-visible (#103 L2.5). */
  ownerReply?: string | null;
  /** When ownerReply was last set; null when no reply. */
  ownerRepliedAt?: string | null;
  /**
   * Own-review loads only — stay site + dates for edit-select labels (#112).
   * Never includes booking_id.
   */
  siteName?: string;
  checkIn?: string;
  checkOut?: string;
};

/** Aggregate for a park (from `v_campground_review_stats`). */
export type CampgroundReviewStats = {
  campgroundId: string;
  reviewCount: number;
  averageRating: number;
};

/** Confirmed past stay the guest may still review. */
export type ReviewableBooking = {
  bookingId: string;
  siteId: string;
  siteName: string;
  checkIn: string;
  checkOut: string;
};
