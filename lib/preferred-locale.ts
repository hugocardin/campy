/**
 * Profile-backed UI language (issue 242).
 * Supported values match next-intl routing: en / fr / es.
 */

import { routing } from "@/i18n/routing";
import { localeFromAcceptLanguage } from "@/lib/locale-from-accept-language";
import { localizedPathname, localePrefixPattern } from "@/lib/locale-path";

export const PREFERRED_LOCALES = routing.locales;
export type PreferredLocale = (typeof PREFERRED_LOCALES)[number];

/** Session cookie: header switcher was used in this browser session. */
export const LOCALE_MANUAL_SWITCH_COOKIE = "campy_locale_manual";

export const LOCALE_MANUAL_SWITCH_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax" as const,
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
};

export const NEXT_LOCALE_COOKIE = "NEXT_LOCALE";

/** Match next-intl's persistent locale cookie so a closed tab keeps the choice. */
export const NEXT_LOCALE_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax" as const,
  maxAge: 60 * 60 * 24 * 365,
  secure: process.env.NODE_ENV === "production",
};

const LOCALE_SET = new Set<string>(PREFERRED_LOCALES);

export function parsePreferredLocale(
  value: string | null | undefined,
): PreferredLocale | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (LOCALE_SET.has(trimmed)) return trimmed as PreferredLocale;
  return null;
}

export function requestHostFromHeaders(headerStore: {
  get(name: string): string | null;
}): string | null {
  return (
    headerStore.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    headerStore.get("host")?.trim() ||
    null
  );
}

export function hostnameFromHost(host: string | null | undefined): string {
  if (!host) return "";
  return host.trim().toLowerCase().split(":")[0] ?? "";
}

/** `.mx` TLD or `MX` geo country → Spanish fallback is available. */
export function isMexicoLocaleHint(input: {
  host?: string | null;
  geoCountry?: string | null;
}): boolean {
  const hostname = hostnameFromHost(input.host);
  const parts = hostname.split(".").filter(Boolean);
  const tld = parts[parts.length - 1];
  if (tld === "mx") return true;
  return (input.geoCountry ?? "").trim().toUpperCase() === "MX";
}

/**
 * First-visit locale: NEXT_LOCALE cookie → Accept-Language → `.mx`/`MX` → en.
 * Explicit URL prefixes are handled by next-intl before this default applies.
 */
export function resolveInitialLocale(input: {
  cookieLocale?: string | null;
  acceptLanguage?: string | null;
  host?: string | null;
  geoCountry?: string | null;
}): PreferredLocale {
  const fromCookie = parsePreferredLocale(input.cookieLocale);
  if (fromCookie) return fromCookie;

  const fromAccept = parsePreferredLocale(
    localeFromAcceptLanguage(input.acceptLanguage),
  );
  if (fromAccept) return fromAccept;

  if (isMexicoLocaleHint({ host: input.host, geoCountry: input.geoCountry })) {
    return "es";
  }
  return "en";
}

export function hasExplicitLocalePrefix(pathname: string): boolean {
  return localePrefixPattern.test(pathname);
}

/**
 * When next-intl would otherwise land on default `en`, `.mx` / `MX` should
 * open `/es`. Returns a redirect pathname or null.
 */
export function mexicoFallbackRedirectPath(input: {
  pathname: string;
  cookieLocale?: string | null;
  acceptLanguage?: string | null;
  host?: string | null;
  geoCountry?: string | null;
}): string | null {
  if (hasExplicitLocalePrefix(input.pathname)) return null;
  if (parsePreferredLocale(input.cookieLocale)) return null;
  if (localeFromAcceptLanguage(input.acceptLanguage)) return null;
  if (!isMexicoLocaleHint({ host: input.host, geoCountry: input.geoCountry })) {
    return null;
  }
  return localizedPathname("es", input.pathname);
}

/**
 * Sign-up seed: keep an existing preference; otherwise take the active locale.
 * Returns the value to write, or null when no write should happen.
 */
export function preferredLocaleSeedValue(
  current: string | null | undefined,
  activeLocale: string | null | undefined,
): PreferredLocale | null {
  if (parsePreferredLocale(current)) return null;
  return parsePreferredLocale(activeLocale);
}

/**
 * Cross-device sign-in: apply saved preferred_locale on a generic/default
 * locale entry. Skip when the URL already names a locale, or the user
 * switched language in this session. Returns a redirect pathname or null.
 */
export function preferredLocaleSignInRedirectPath(input: {
  pathname: string;
  preferredLocale?: string | null;
  manualSwitch?: boolean;
}): string | null {
  if (input.manualSwitch) return null;
  const preferred = parsePreferredLocale(input.preferredLocale);
  if (!preferred) return null;
  if (hasExplicitLocalePrefix(input.pathname)) return null;
  if (preferred === routing.defaultLocale) return null;
  return localizedPathname(preferred, input.pathname);
}

/**
 * Sign-in locale: apply a saved preference when it differs from the current
 * locale and the user did not manually switch. Prefixed destinations stay
 * stable on later requests because middleware skips explicit locale prefixes.
 */
export function preferredLocaleAfterSignIn(input: {
  currentLocale?: string | null;
  preferredLocale?: string | null;
  manualSwitch?: boolean;
}): PreferredLocale {
  const current = parsePreferredLocale(input.currentLocale) ?? routing.defaultLocale;
  if (input.manualSwitch) return current;
  return parsePreferredLocale(input.preferredLocale) ?? current;
}

/**
 * Skip the profile lookup when this request cannot receive a locale redirect.
 */
export function preferredLocaleRedirectEligible(input: {
  method: string;
  hasNextAction: boolean;
  pathname: string;
  manualSwitch: boolean;
  staticAsset: boolean;
}): boolean {
  if (input.method !== "GET") return false;
  if (input.hasNextAction) return false;
  if (input.manualSwitch) return false;
  if (input.staticAsset) return false;
  if (hasExplicitLocalePrefix(input.pathname)) return false;
  return true;
}

/**
 * Recipient language: profiles.preferred_locale, then booking
 * confirmation_locale, then en. Legacy notification prefs may sit between
 * confirmation and en when no booking locale is available.
 */
export function resolveRecipientCommunicationLocale(input: {
  preferredLocale?: string | null;
  confirmationLocale?: string | null;
  fallbackLocale?: string | null;
}): PreferredLocale {
  return (
    parsePreferredLocale(input.preferredLocale) ??
    parsePreferredLocale(input.confirmationLocale) ??
    parsePreferredLocale(input.fallbackLocale) ??
    "en"
  );
}

/** Signed-in save must succeed before cookies / navigation change. */
export function localeSwitchMayCommit(input: {
  signedIn: boolean;
  saveFailed: boolean;
  missingColumn: boolean;
}): boolean {
  if (!input.signedIn) return true;
  if (input.missingColumn) return true;
  return !input.saveFailed;
}
