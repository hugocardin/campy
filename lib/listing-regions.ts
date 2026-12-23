/**
 * Multi-country region filter helpers for guest search (#194 slice 2).
 *
 * Canonical subdivision codes are unique across CA / US / MX. Alias lookup
 * prefers an exact code, then a unique name/alias. Ambiguous folds (Quebec
 * `Que.` vs Mexico `QUE`) resolve only when the spelling is not itself a code.
 *
 * Callers look up `lib/countries.ts` — do not scatter country conditionals.
 */

import {
  COUNTRIES,
  COUNTRY_CODES,
  countryForRegionCode,
  foldCountryKey,
  type CountryCode,
} from "@/lib/countries";

/** Max aliases passed to search_campgrounds / near-me RPC text[] (matches DB cap). */
export const REGION_ALIAS_MATCH_MAX = 32;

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

function subdivisionAliases(
  country: CountryCode,
  code: string,
): readonly string[] {
  const sub = COUNTRIES[country].subdivisions.find((item) => item.code === code);
  if (!sub) return [];
  return uniqueAliases([
    sub.code,
    sub.names.en,
    sub.names.fr,
    sub.names.es,
    ...sub.aliases,
  ]);
}

function exactRegionCode(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  if (!upper) return null;
  return countryForRegionCode(upper) ? upper : null;
}

/**
 * Resolve a URL/query/DB string to a canonical subdivision code.
 * Exact codes win (`QUE` → Querétaro). Other spellings match names/aliases
 * and ignore foreign codes so `Que.` still maps to Quebec.
 */
export function resolveListingRegionCode(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim().slice(0, 100);
  if (!trimmed) return null;

  const exact = exactRegionCode(trimmed);
  if (exact) return exact;

  const folded = foldCountryKey(trimmed);
  if (!folded) return null;

  const hits = new Set<string>();
  for (const country of COUNTRY_CODES) {
    for (const sub of COUNTRIES[country].subdivisions) {
      const aliasHit = [sub.names.en, sub.names.fr, sub.names.es, ...sub.aliases]
        .some((alias) => foldCountryKey(alias) === folded);
      if (aliasHit) hits.add(sub.code);
    }
  }
  return hits.size === 1 ? [...hits][0]! : null;
}

export function isListingRegionCode(value: string): boolean {
  return countryForRegionCode(value) != null;
}

/** Stable filter key for the URL: only canonical codes (unknown → null / All). */
export function listingRegionFilterKey(
  raw: string | null | undefined,
): string | null {
  return resolveListingRegionCode(raw);
}

/**
 * Controlled alias strings to match against `campgrounds.province`.
 * Unknown / malicious URL values resolve to [] — never pass raw user input.
 */
export function listingRegionMatchValues(
  filterKey: string,
  rawDbProvinces?: Iterable<string | null | undefined>,
): string[] {
  const code = resolveListingRegionCode(filterKey);
  const country = code ? countryForRegionCode(code) : null;
  if (!code || !country) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  let truncated = false;

  const add = (value: string) => {
    if (!value || seen.has(value)) return;
    if (out.length >= REGION_ALIAS_MATCH_MAX) {
      truncated = true;
      return;
    }
    seen.add(value);
    out.push(value);
  };

  if (rawDbProvinces) {
    for (const raw of rawDbProvinces) {
      if (raw == null) continue;
      if (!raw.trim()) continue;
      if (resolveListingRegionCode(raw) === code) {
        add(raw);
      }
    }
  }

  for (const alias of subdivisionAliases(country, code)) {
    add(alias);
  }

  if (truncated) {
    console.warn(
      `[listing-regions] listingRegionMatchValues truncated to ${REGION_ALIAS_MATCH_MAX} for ${code}`,
    );
  }

  return out;
}

/**
 * Distinct filter option keys from raw DB province strings.
 * Unknown free-text is omitted so the dropdown never offers a value the
 * filter cannot apply.
 */
export function uniqueListingRegionFilterKeys(
  rawProvinces: Iterable<string | null | undefined>,
): string[] {
  const keys = new Set<string>();
  for (const raw of rawProvinces) {
    const code = resolveListingRegionCode(raw);
    if (code) keys.add(code);
  }
  return [...keys].sort((a, b) => a.localeCompare(b, "en"));
}

export function distinctListingRegionRaws(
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
