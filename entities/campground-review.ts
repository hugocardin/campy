/** Public guest review row (L2). */
export type CampgroundReview = {
  id: string;
  campgroundId: string;
  bookingId: string;
  userId: string;
  rating: number;
  body: string | null;
  authorDisplayName: string;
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
