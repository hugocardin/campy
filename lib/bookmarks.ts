/**
 * Pure helpers for campground bookmark intent (B6 / #100 review).
 */

/** Normalize client intent: only exact boolean true means "save". */
export function parseBookmarkIntent(bookmarked: unknown): boolean | null {
  if (bookmarked === true) return true;
  if (bookmarked === false) return false;
  return null;
}
