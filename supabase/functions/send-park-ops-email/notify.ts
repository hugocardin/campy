/**
 * Park-ops notification helpers (#196 slice 2).
 * Pure: recipients, locale preference, arrival grouping, sendable email.
 * No Deno or Supabase imports so Node tests can load this file.
 */

export type ParkOpsEmailLocale = "en" | "fr";

export const PARK_OPS_ADMIN_ROLE_CODES = ["admin", "platform_admin"] as const;

export type ParkOpsRecipientSource = {
  id: string;
  email: string | null;
  fullName: string | null;
  deletedAt: string | null;
  notificationPreferences: unknown;
  roleCode: string | null;
};

export type ParkOpsRecipient = {
  id: string;
  email: string;
  fullName: string | null;
  locale: ParkOpsEmailLocale;
};

export type ParkOpsArrivalRow = {
  bookingId: string;
  campgroundId: string;
  parkName: string;
  siteName: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guestName: string | null;
  guestEmail: string | null;
  guestDeleted: boolean;
  adultCount: number | null;
  childAges: number[];
  petCount: number | null;
  guestCount: number | null;
};

export type ParkOpsArrivalGroup = {
  campgroundId: string;
  parkName: string;
  arrivals: ParkOpsArrivalRow[];
};

export function isSendableEmail(
  email: string | null | undefined,
): email is string {
  if (email == null) return false;
  const trimmed = email.trim();
  if (!trimmed.includes("@")) return false;
  if (trimmed.toLowerCase().endsWith(".invalid")) return false;
  return true;
}

function localeFromUnknown(value: unknown): ParkOpsEmailLocale | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "fr" || trimmed.startsWith("fr-")) return "fr";
  if (trimmed === "en" || trimmed.startsWith("en-")) return "en";
  return null;
}

/** Recipient preference if stored; otherwise en. */
export function resolveParkOpsEmailLocale(
  notificationPreferences: unknown,
): ParkOpsEmailLocale {
  if (
    notificationPreferences == null ||
    typeof notificationPreferences !== "object" ||
    Array.isArray(notificationPreferences)
  ) {
    return "en";
  }
  const prefs = notificationPreferences as Record<string, unknown>;
  return (
    localeFromUnknown(prefs.locale) ??
    localeFromUnknown(prefs.email_locale) ??
    localeFromUnknown(prefs.preferred_locale) ??
    "en"
  );
}

export function isParkOpsAdminRole(
  roleCode: string | null | undefined,
): boolean {
  return (
    roleCode === "admin" ||
    roleCode === "platform_admin"
  );
}

/**
 * Park owner plus campground admins (admin | platform_admin).
 * Dedupes by profile id and by lowercase email. Skips deleted / unsendable.
 */
export function selectParkOpsRecipients(input: {
  owner: ParkOpsRecipientSource | null;
  admins: ParkOpsRecipientSource[];
}): ParkOpsRecipient[] {
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  const out: ParkOpsRecipient[] = [];

  const consider = (row: ParkOpsRecipientSource | null) => {
    if (!row) return;
    if (row.deletedAt) return;
    if (!isSendableEmail(row.email)) return;
    const email = row.email.trim();
    const emailKey = email.toLowerCase();
    if (seenIds.has(row.id) || seenEmails.has(emailKey)) return;
    seenIds.add(row.id);
    seenEmails.add(emailKey);
    const name = row.fullName?.trim() || null;
    out.push({
      id: row.id,
      email,
      fullName: name && name.length > 0 ? name : null,
      locale: resolveParkOpsEmailLocale(row.notificationPreferences),
    });
  };

  consider(input.owner);
  for (const admin of input.admins) {
    if (!isParkOpsAdminRole(admin.roleCode)) continue;
    consider(admin);
  }
  return out;
}

export function groupArrivalsByPark(
  rows: ParkOpsArrivalRow[],
): ParkOpsArrivalGroup[] {
  const groups = new Map<string, ParkOpsArrivalGroup>();
  for (const row of rows) {
    const existing = groups.get(row.campgroundId);
    if (existing) {
      existing.arrivals.push(row);
      continue;
    }
    groups.set(row.campgroundId, {
      campgroundId: row.campgroundId,
      parkName: row.parkName,
      arrivals: [row],
    });
  }
  return [...groups.values()].filter((group) => group.arrivals.length > 0);
}

export function parksWithArrivals(
  groups: ParkOpsArrivalGroup[],
): ParkOpsArrivalGroup[] {
  return groups.filter((group) => group.arrivals.length > 0);
}

export function calendarDateInTimeZone(
  timeZone: string,
  instant: Date,
): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (!year || !month || !day) {
    throw new Error(`calendarDateInTimeZone failed for ${timeZone}`);
  }
  return `${year}-${month}-${day}`;
}

export const OPERATOR_FALLBACK_TIME_ZONE = "America/Toronto";

export function roleCodeFromJoin(value: unknown): string | null {
  if (Array.isArray(value)) return roleCodeFromJoin(value[0]);
  if (
    value !== null &&
    typeof value === "object" &&
    "code" in value &&
    typeof (value as { code: unknown }).code === "string"
  ) {
    const code = (value as { code: string }).code.trim();
    return code.length > 0 ? code : null;
  }
  return null;
}

export function parseChildAges(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const ages: number[] = [];
  for (const item of raw) {
    const n = typeof item === "number" ? item : Number(item);
    if (Number.isInteger(n) && n >= 0 && n <= 17) ages.push(n);
  }
  return ages;
}
