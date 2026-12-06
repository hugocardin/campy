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
