/**
 * Canonical Canadian province/territory codes for guest search filters.
 * Admin may still store free-text aliases; filter matching expands to aliases.
 *
 * Subdivision codes and aliases come from the central country config
 * (`lib/countries.ts`, #194). Guest search uses `lib/listing-regions.ts`
 * so CA / US / MX regions share one filter path.
 */

import {
  COUNTRIES,
  foldCountryKey,
  resolveRegionCode,
} from "@/lib/countries";

export const CANADIAN_PROVINCE_CODES = [
  "AB",
  "BC",
  "MB",
  "NB",
  "NL",
  "NS",
  "NT",
  "NU",
  "ON",
  "PE",
  "QC",
  "SK",
  "YT",
] as const;

export type CanadianProvinceCode = (typeof CANADIAN_PROVINCE_CODES)[number];

/** Max aliases passed to search_campgrounds / near-me RPC text[] (matches DB cap). */
export const PROVINCE_ALIAS_MATCH_MAX = 32;

function uniqueAliases(values: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** Display / DB aliases per code (code itself included). */
export const CANADIAN_PROVINCE_ALIASES: Record<
  CanadianProvinceCode,
  readonly string[]
> = Object.fromEntries(
  COUNTRIES.CA.subdivisions.map((sub) => [
    sub.code,
    uniqueAliases([
      sub.code,
      sub.names.en,
      sub.names.fr,
      sub.names.es,
      ...sub.aliases,
    ]),
  ]),
) as unknown as Record<CanadianProvinceCode, readonly string[]>;

const CODE_SET = new Set<string>(CANADIAN_PROVINCE_CODES);

/** Fold for alias lookup: strip accents/punctuation, lowercase. */
export function foldProvinceKey(raw: string): string {
  return foldCountryKey(raw);
}

function buildFoldedAliasToCode(): Map<string, CanadianProvinceCode> {
  const map = new Map<string, CanadianProvinceCode>();
  for (const code of CANADIAN_PROVINCE_CODES) {
    for (const alias of CANADIAN_PROVINCE_ALIASES[code]) {
      const folded = foldProvinceKey(alias);
      if (!folded) continue;
      const existing = map.get(folded);
      if (existing != null && existing !== code) {
        throw new Error(
          `Folded province alias collision: "${alias}" → "${folded}" maps to both ${existing} and ${code}`,
        );
      }
      map.set(folded, code);
    }
  }
  return map;
}

export function isCanadianProvinceCode(
  value: string,
): value is CanadianProvinceCode {
  return CODE_SET.has(value);
}

/**
 * Resolve a URL/query/DB string to a canonical 2-letter code when possible.
 * Returns null when the value is empty or not a known alias.
 * Trims for fold/lookup only — callers may still pass exact DB spellings
 * into RPC `province_aliases` (matched with `lower(btrim(...))`).
 */
export function resolveProvinceCode(
  raw: string | null | undefined,
): CanadianProvinceCode | null {
  const code = resolveRegionCode("CA", raw);
  if (!code || !isCanadianProvinceCode(code)) return null;
  return code;
}

/**
 * Stable filter key for the URL: only canonical codes (unknown → null / All).
 */
export function provinceFilterKey(
  raw: string | null | undefined,
): CanadianProvinceCode | null {
  return resolveProvinceCode(raw);
}

/**
 * Controlled alias strings to match against `campgrounds.province` for a code.
 * Unknown / malicious URL values resolve to [] — never pass raw user input.
 *
 * When `rawDbProvinces` is provided, exact (untrimmed) DB spellings that fold
 * to the code are added **first**, then static aliases. RPCs match with
 * `lower(btrim(province)) = ANY(...)`, so padding is fine without PostgREST
 * `.in()` URL serialization. Cap prefers real DB spellings.
 * Capped at {@link PROVINCE_ALIAS_MATCH_MAX}; warns if truncated.
 */
export function provinceMatchValues(
  filterKey: string,
  rawDbProvinces?: Iterable<string | null | undefined>,
): string[] {
  const code = resolveProvinceCode(filterKey);
  if (!code) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  let truncated = false;

  const add = (value: string) => {
    if (!value || seen.has(value)) return;
    if (out.length >= PROVINCE_ALIAS_MATCH_MAX) {
      truncated = true;
      return;
    }
    seen.add(value);
    out.push(value);
  };

  if (rawDbProvinces) {
    for (const raw of rawDbProvinces) {
      if (raw == null) continue;
      // Keep exact DB spelling for RPC text[]; trim only inside resolveProvinceCode.
      if (!raw.trim()) continue;
      if (resolveProvinceCode(raw) === code) {
        add(raw);
      }
    }
  }

  for (const alias of CANADIAN_PROVINCE_ALIASES[code]) {
    add(alias);
  }

  if (truncated) {
    console.warn(
      `[canadian-provinces] provinceMatchValues truncated to ${PROVINCE_ALIAS_MATCH_MAX} for ${code}`,
    );
  }

  return out;
}

/**
 * Build the distinct filter option list from raw DB province strings.
 * Collapses aliases to known codes only — unknown free-text is omitted so the
 * dropdown never offers a value the filter cannot apply (codes-only matching).
 */
export function uniqueProvinceFilterKeys(
  rawProvinces: Iterable<string | null | undefined>,
): string[] {
  const keys = new Set<string>();
  for (const raw of rawProvinces) {
    const code = resolveProvinceCode(raw);
    if (code) keys.add(code);
  }
  return [...keys].sort((a, b) => a.localeCompare(b, "en"));
}

/**
 * Distinct exact province strings from the DB (preserves padding/spelling).
 * Skips null/whitespace-only; dedupes by exact string equality.
 */
export function distinctProvinceRaws(
  rawProvinces: Iterable<string | null | undefined>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawProvinces) {
    if (raw == null) continue;
    if (!raw.trim()) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

/** Exported for tests — builds the folded map and asserts no collisions. */
export function assertNoFoldedAliasCollisions(): void {
  buildFoldedAliasToCode();
}
