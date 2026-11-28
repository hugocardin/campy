import { normalizeLookupCode } from "@/lib/lookup-code";

/**
 * App-level cap for site type `code` (UTF-16 length after trim + uppercase).
 * Mirrored by `site_types_code_format` CHECK (length ≤ 64 + regex).
 */
export const SITE_TYPE_CODE_MAX_LENGTH = 64;

/**
 * App-level cap for `label_en` / `label_fr` (UTF-16 length after trim).
 * Mirrored by `site_types_label_*_length` CHECKs.
 */
export const SITE_TYPE_LABEL_MAX_LENGTH = 120;

/** Identifier shape after normalize (no spaces/punctuation; URL- and i18n-safe). */
export const SITE_TYPE_CODE_FORMAT = /^[A-Z][A-Z0-9_]*$/;

/**
 * Seeded codes protected from delete/rename (`protect_seeded_site_type_codes`).
 * Behaviour flags now live on `site_types` columns (#67); this list is only
 * for rename/delete protection and locking attribute edits — keep in sync with
 * the SQL trigger.
 */
export const PROTECTED_SITE_TYPE_CODES = [
  "TENT",
  "RV",
  "RV_AND_TENT",
  "LODGING",
] as const;

const PROTECTED_SITE_TYPE_CODE_SET = new Set<string>(PROTECTED_SITE_TYPE_CODES);

export type NormalizeSiteTypeCodeResult =
  | { ok: true; code: string }
  | { ok: false; reason: "missing" | "too_long" | "invalid_format" };

/**
 * Trim, uppercase, length-cap, then enforce {@link SITE_TYPE_CODE_FORMAT}.
 */
export function normalizeSiteTypeCode(
  input: unknown,
): NormalizeSiteTypeCodeResult {
  const normalized = normalizeLookupCode(input, SITE_TYPE_CODE_MAX_LENGTH);
  if (!normalized.ok) {
    return normalized;
  }
  if (!SITE_TYPE_CODE_FORMAT.test(normalized.code)) {
    return { ok: false, reason: "invalid_format" };
  }
  return normalized;
}

/**
 * Seeded site type codes. Block delete/rename like hookup amenities
 * (`protect_seeded_site_type_codes` trigger). Attribute edits are also locked
 * in `updateSiteTypeAction` (labels still editable).
 */
export function isProtectedSiteTypeCode(
  code: string | undefined | null,
): boolean {
  return PROTECTED_SITE_TYPE_CODE_SET.has((code ?? "").trim().toUpperCase());
}

/**
 * Locale-aware conjunction list of protected codes for admin copy (`{codes}`).
 * Pass a BCP 47 locale (e.g. `en-CA` / `fr-CA`) so fr gets "et", en gets "and".
 */
export function formatProtectedSiteTypeCodes(locale: string): string {
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(
    PROTECTED_SITE_TYPE_CODES,
  );
}

/** True when a string looks like a site type code (after trim + uppercase). */
export function isSiteTypeCodeShape(
  value: string | undefined | null,
): boolean {
  if (value == null) return false;
  const code = value.trim().toUpperCase();
  if (!code || code.length > SITE_TYPE_CODE_MAX_LENGTH) return false;
  return SITE_TYPE_CODE_FORMAT.test(code);
}
