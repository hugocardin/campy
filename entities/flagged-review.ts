/** One flag on a review in the L2.4 admin queue payload. */
export type OpenReviewFlag = {
  id: string;
  reason: string;
  isOwnerFlag: boolean;
  createdAt: string;
  /** open = actionable; actioned = read-only context behind a current hide. */
  status: "open" | "actioned";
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
  /** Open flag count only (dismiss / queue cap semantics). */
  flagCount: number;
  hasOwnerFlag: boolean;
  latestFlagAt: string;
  /**
   * Total actioned source=report flags matching the current-hide window
   * (may exceed the capped flags array length).
   */
  contextFlagCount: number;
  flags: OpenReviewFlag[];
};

/** Cap-aware payload from `list_open_flagged_campground_reviews`. */
export type OpenFlaggedReviewsPage = {
  groups: FlaggedReviewGroup[];
  hasMore: boolean;
};
