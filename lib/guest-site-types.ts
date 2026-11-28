/**
 * Guest search fine site-type filters (issue #24 / #67).
 * Codes match `site_types.code` where `guest_filterable`.
 * Coarse `stay` (camping/lodging) remains; fine types AND with it when both set.
 * Lodging vs camping for a code comes from `site_types.is_lodging` (catalog).
 */
import { isSiteTypeCodeShape } from "@/lib/site-types/code";
import type { StayKind } from "@/lib/stay-kind";
import { stayKindAllowsRigLength } from "@/lib/stay-kind";

/** Guest fine site-type code (dynamic; validated as identifier shape). */
export type GuestSiteTypeCode = string;

/** Checkbox / URL option loaded from `site_types` (+ stale URL selections). */
export type GuestSiteTypeOption = {
  code: string;
  is_lodging: boolean;
  label_en: string;
  label_fr: string;
  guest_filterable: boolean;
};

/** Cap aligned with RPC `normalize_campground_site_filter_params`. */
export const GUEST_SITE_TYPE_CODES_MAX = 16;

export function isGuestSiteTypeCode(
  value: string | undefined | null,
): value is GuestSiteTypeCode {
  return isSiteTypeCodeShape(value);
}

/**
 * Dedupe + stable A–Z order. Keeps well-formed codes only.
 * Caps at {@link GUEST_SITE_TYPE_CODES_MAX} (RPC disables the filter above that).
 * Unknown / non-filterable codes are left for the RPC, which fail-closes when
 * none survive (`site_types_filter` NULL).
 */
export function normalizeGuestSiteTypes(
  types: readonly GuestSiteTypeCode[] | undefined | null,
): GuestSiteTypeCode[] {
  if (types == null || types.length === 0) return [];
  const selected = new Set<string>();
  for (const raw of types) {
    const code = String(raw).trim().toUpperCase();
    if (!isSiteTypeCodeShape(code)) continue;
    selected.add(code);
  }
  const ordered = [...selected].sort((a, b) => a.localeCompare(b));
  // Match RPC: oversized input disables the fine-type filter.
  if (ordered.length > GUEST_SITE_TYPE_CODES_MAX) return [];
  return ordered;
}

/**
 * Parse `types` URL param: comma-separated codes (case-insensitive).
 * Dedupes and stable-orders.
 */
export function parseGuestSiteTypes(
  value: string | undefined | null,
): GuestSiteTypeCode[] {
  if (value == null || value.trim() === "") return [];
  const parts = value.split(",").map((part) => part.trim().toUpperCase());
  return normalizeGuestSiteTypes(parts);
}

/** Serialize for URL (`tent,rv`). Empty → omit. */
export function formatGuestSiteTypesParam(
  types: readonly GuestSiteTypeCode[] | undefined | null,
): string | undefined {
  const normalized = normalizeGuestSiteTypes(types);
  if (normalized.length === 0) return undefined;
  return normalized.map((c) => c.toLowerCase()).join(",");
}

export function lodgingCodesFromOptions(
  options: readonly GuestSiteTypeOption[],
): Set<string> {
  return new Set(
    options.filter((o) => o.is_lodging).map((o) => o.code.trim().toUpperCase()),
  );
}

/**
 * Drop types incompatible with coarse stay using `is_lodging` from catalog.
 * When `lodgingCodes` is empty/unknown, leave selection unchanged (RPC still
 * applies stay via `site_types.is_lodging`).
 */
export function siteTypesForStayKind(
  types: readonly GuestSiteTypeCode[] | undefined | null,
  stayKind: StayKind | undefined | null,
  lodgingCodes?: ReadonlySet<string> | null,
): GuestSiteTypeCode[] {
  const normalized = normalizeGuestSiteTypes(types);
  if (!lodgingCodes || lodgingCodes.size === 0) return normalized;
  if (stayKind === "lodging") {
    return normalized.filter((c) => lodgingCodes.has(c));
  }
  if (stayKind === "camping") {
    return normalized.filter((c) => !lodgingCodes.has(c));
  }
  return normalized;
}

/** Fine camping types are only meaningful when stay allows camping attrs. */
export function stayKindAllowsCampingSiteTypes(
  stay: StayKind | undefined | null,
): boolean {
  return stayKindAllowsRigLength(stay);
}

/**
 * Rig length / driveway apply unless the guest is lodging-only:
 * coarse `stay=lodging`, or fine types all lodging (when lodging set known).
 */
export function campingSiteAttrsAllowed(
  stayKind: StayKind | undefined | null,
  siteTypes: readonly GuestSiteTypeCode[] | undefined | null,
  lodgingCodes?: ReadonlySet<string> | null,
): boolean {
  if (!stayKindAllowsRigLength(stayKind)) return false;
  const normalized = normalizeGuestSiteTypes(siteTypes);
  if (normalized.length === 0) return true;
  if (!lodgingCodes || lodgingCodes.size === 0) return true;
  return !normalized.every((c) => lodgingCodes.has(c));
}

/** Guest-search checkbox catalog: only `guest_filterable` rows. */
export function guestSearchSiteTypeCatalog<
  T extends { guest_filterable: boolean },
>(types: readonly T[]): T[] {
  return types.filter((t) => t.guest_filterable);
}

/**
 * Checkbox options: guest_filterable catalog plus URL-only (stale) codes so
 * the guest can uncheck. Stale codes look up `is_lodging` / labels from the
 * full catalog when present (keeps client lodgingCodes aligned with server).
 * Truly unknown codes default to non-lodging labels=code.
 */
export function guestSiteTypeOptionsFromCatalogAndSelection(
  catalog: readonly GuestSiteTypeOption[],
  selected: readonly string[],
): GuestSiteTypeOption[] {
  const allByCode = new Map<string, GuestSiteTypeOption>();
  for (const row of catalog) {
    const code = row.code.trim().toUpperCase();
    if (!code) continue;
    allByCode.set(code, {
      code,
      is_lodging: row.is_lodging,
      label_en: row.label_en,
      label_fr: row.label_fr,
      guest_filterable: row.guest_filterable,
    });
  }

  const byCode = new Map<string, GuestSiteTypeOption>();
  for (const row of guestSearchSiteTypeCatalog(catalog)) {
    const code = row.code.trim().toUpperCase();
    if (!code) continue;
    const known = allByCode.get(code)!;
    byCode.set(code, { ...known, guest_filterable: true });
  }
  for (const raw of selected) {
    const code = String(raw).trim().toUpperCase();
    if (!isSiteTypeCodeShape(code) || byCode.has(code)) continue;
    const known = allByCode.get(code);
    if (known) {
      byCode.set(code, { ...known, guest_filterable: false });
      continue;
    }
    byCode.set(code, {
      code,
      is_lodging: false,
      label_en: code,
      label_fr: code,
      guest_filterable: false,
    });
  }
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}
