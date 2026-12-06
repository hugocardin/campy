/** One open flag on a review (L2.4 queue payload). */
export type OpenReviewFlag = {
  id: string;
  reason: string;
  isOwnerFlag: boolean;
  createdAt: string;
  /** report = flag RPC; owner_hide_audit = append-only hide audit (#119). */
  source: "report" | "owner_hide_audit";
};

/** Open flags grouped by review for the support admin queue. */
export type FlaggedReviewGroup = {
  reviewId: string;
  campgroundId: string;
  campgroundName: string;
  rating: number;
  body: string | null;
  authorDisplayName: string | null;
  reviewCreatedAt: string;
  hiddenAt: string | null;
  flagCount: number;
  hasOwnerFlag: boolean;
  latestFlagAt: string;
  flags: OpenReviewFlag[];
};

/** Cap-aware payload from `list_open_flagged_campground_reviews`. */
export type OpenFlaggedReviewsPage = {
  groups: FlaggedReviewGroup[];
  hasMore: boolean;
};
