import type { StayKind } from "@/lib/stay-kind";

/**
 * Base-search site type buckets (issue #152 slice 2).
 * UI options are RV, Tent, and Cabin / Lodging. `RV_AND_TENT` stays hidden.
 * URL key: `siteTypes` (`rv`, `tent`, `cabin`). Empty = any.
 *
 * Legacy `types` URLs keep exact site-type codes until the guest edits the
 * site-type control.
 */

export const SEARCH_QUERY_SITE_BUCKETS = "siteTypes";

export const SEARCH_SITE_BUCKETS = ["rv", "tent", "cabin"] as const;
export type SearchSiteBucket = (typeof SEARCH_SITE_BUCKETS)[number];

const BUCKET_SET = new Set<string>(SEARCH_SITE_BUCKETS);

export function isSearchSiteBucket(
  value: string | undefined | null,
): value is SearchSiteBucket {
  return value != null && BUCKET_SET.has(value);
}

/** Stable UI order: RV, Tent, Cabin. */
export function normalizeSearchSiteBuckets(
  buckets: readonly string[] | undefined | null,
): SearchSiteBucket[] {
  if (buckets == null || buckets.length === 0) return [];
  const selected = new Set<SearchSiteBucket>();
  for (const raw of buckets) {
    const bucket = String(raw).trim().toLowerCase();
    if (isSearchSiteBucket(bucket)) selected.add(bucket);
  }
  return SEARCH_SITE_BUCKETS.filter((bucket) => selected.has(bucket));
}

export function parseSearchSiteBuckets(
  value: string | undefined | null,
): SearchSiteBucket[] {
  if (value == null || value.trim() === "") return [];
  return normalizeSearchSiteBuckets(value.split(","));
}

/** Serialize for URL. Empty → omit. */
export function formatSearchSiteBucketsParam(
  buckets: readonly SearchSiteBucket[] | undefined | null,
): string | undefined {
  const normalized = normalizeSearchSiteBuckets(buckets);
  if (normalized.length === 0) return undefined;
  return normalized.join(",");
}

/**
 * Expand UI buckets to `site_types.code` values for the search RPC.
 * RV matches RV and RV_AND_TENT; Tent matches TENT and RV_AND_TENT;
 * Cabin matches LODGING.
 */
export function expandSearchSiteBuckets(
  buckets: readonly SearchSiteBucket[] | undefined | null,
): string[] {
  const normalized = normalizeSearchSiteBuckets(buckets);
  const codes = new Set<string>();
  for (const bucket of normalized) {
    if (bucket === "rv") {
      codes.add("RV");
      codes.add("RV_AND_TENT");
    } else if (bucket === "tent") {
      codes.add("TENT");
      codes.add("RV_AND_TENT");
    } else {
      codes.add("LODGING");
    }
  }
  return [...codes].sort((a, b) => a.localeCompare(b));
}

/**
 * Display buckets for a legacy exact `types` selection.
 * `RV_AND_TENT` checks both RV and Tent so the hidden code is still visible
 * as the two UI options it covers. Search keeps the legacy codes until the
 * guest changes the selection.
 */
export function siteBucketsFromLegacyTypes(
  types: readonly string[] | undefined | null,
): SearchSiteBucket[] {
  if (types == null || types.length === 0) return [];
  const codes = new Set(types.map((code) => code.trim().toUpperCase()));
  const buckets: SearchSiteBucket[] = [];
  if (codes.has("RV") || codes.has("RV_AND_TENT")) buckets.push("rv");
  if (codes.has("TENT") || codes.has("RV_AND_TENT")) buckets.push("tent");
  if (codes.has("LODGING") || codes.has("CABIN")) buckets.push("cabin");
  return buckets;
}

/**
 * Drop buckets that conflict with coarse stay: cabin is lodging-only;
 * RV and Tent are camping-only.
 */
export function siteBucketsForStayKind(
  buckets: readonly SearchSiteBucket[] | undefined | null,
  stayKind: StayKind | undefined | null,
): SearchSiteBucket[] {
  const normalized = normalizeSearchSiteBuckets(buckets);
  if (stayKind === "camping") {
    return normalized.filter((bucket) => bucket !== "cabin");
  }
  if (stayKind === "lodging") {
    return normalized.filter((bucket) => bucket === "cabin");
  }
  return normalized;
}
