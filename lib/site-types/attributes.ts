/**
 * Site-type behaviour flags stored on `site_types` (issue #67).
 * Prefer these over hard-coded code lists in forms, actions, and guest search.
 */

export type SiteTypeAttributes = {
  is_lodging: boolean;
  requires_max_rig: boolean;
  allows_driveway: boolean;
  guest_filterable: boolean;
};

export type SiteTypeLabels = {
  label_en: string;
  label_fr: string;
};

/** Pick locale label; fr* → label_fr, else label_en. Falls back across locales. */
export function siteTypeLabel(
  labels: SiteTypeLabels,
  locale: string | undefined | null,
): string {
  const isFr = (locale ?? "").toLowerCase().startsWith("fr");
  const primary = isFr ? labels.label_fr : labels.label_en;
  const fallback = isFr ? labels.label_en : labels.label_fr;
  const trimmed = primary.trim();
  if (trimmed) return trimmed;
  const fb = fallback.trim();
  return fb || "";
}

export function lodgingCodeSet<T extends { code: string; is_lodging: boolean }>(
  types: readonly T[],
): Set<string> {
  return new Set(
    types.filter((t) => t.is_lodging).map((t) => t.code.trim().toUpperCase()),
  );
}

export function isLodgingSiteTypeAttrs(
  attrs: Pick<SiteTypeAttributes, "is_lodging"> | undefined | null,
): boolean {
  return Boolean(attrs?.is_lodging);
}

export function siteTypeRequiresMaxRigLengthAttrs(
  attrs: Pick<SiteTypeAttributes, "requires_max_rig"> | undefined | null,
): boolean {
  return Boolean(attrs?.requires_max_rig);
}

export function siteTypeAllowsDrivewayAttrs(
  attrs: Pick<SiteTypeAttributes, "allows_driveway"> | undefined | null,
): boolean {
  // Default true when attrs missing (legacy callers) — matches column default.
  if (attrs == null) return true;
  return Boolean(attrs.allows_driveway);
}
