/**
 * Guest search layout (`view` URL). Display-only — does not change RPC results.
 * Default `split` is omitted from the URL.
 */

export const SEARCH_VIEW_MODES = ["split", "list", "map"] as const;

export type SearchViewMode = (typeof SEARCH_VIEW_MODES)[number];

export const DEFAULT_SEARCH_VIEW_MODE: SearchViewMode = "split";

export const SEARCH_QUERY_VIEW = "view";

const VIEW_SET = new Set<string>(SEARCH_VIEW_MODES);

export function parseSearchViewMode(
  value: string | undefined | null,
): SearchViewMode {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (VIEW_SET.has(normalized)) return normalized as SearchViewMode;
  return DEFAULT_SEARCH_VIEW_MODE;
}

/** URL value, or undefined when the default Split layout should stay omitted. */
export function formatSearchViewModeParam(
  mode: SearchViewMode | undefined | null,
): string | undefined {
  const parsed = parseSearchViewMode(mode ?? undefined);
  return parsed === DEFAULT_SEARCH_VIEW_MODE ? undefined : parsed;
}
