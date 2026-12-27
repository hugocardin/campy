/**
 * Park-ops notification helpers (#196 slice 2).
 * Pure: recipients, locale preference, arrival grouping, sendable email.
 * No Deno or Supabase imports so Node tests can load this file.
 */

export type ParkOpsEmailLocale = "en" | "fr" | "es";

export const PARK_OPS_ADMIN_ROLE_CODES = ["admin", "platform_admin"] as const;

export type ParkOpsRecipientSource = {
  id: string;
  email: string | null;
  fullName: string | null;
  deletedAt: string | null;
  notificationPreferences: unknown;
  preferredLocale?: string | null;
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
  ownerId: string | null;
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
  ownerId: string | null;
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
  if (trimmed === "es" || trimmed.startsWith("es-")) return "es";
  if (trimmed === "en" || trimmed.startsWith("en-")) return "en";
  return null;
}

/** Recipient preference if stored; otherwise en. */
export function resolveParkOpsEmailLocale(
  notificationPreferences: unknown,
  preferredLocale?: string | null,
): ParkOpsEmailLocale {
  const fromProfile = localeFromUnknown(preferredLocale);
  if (fromProfile) return fromProfile;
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
      locale: resolveParkOpsEmailLocale(
        row.notificationPreferences,
        row.preferredLocale,
      ),
    });
  };

  consider(input.owner);
  for (const admin of input.admins) {
    if (!isParkOpsAdminRole(admin.roleCode)) continue;
    consider(admin);
  }
  return out;
}

function compareArrivalRows(a: ParkOpsArrivalRow, b: ParkOpsArrivalRow): number {
  const site = a.siteName.localeCompare(b.siteName);
  if (site !== 0) return site;
  return a.bookingId.localeCompare(b.bookingId);
}

export function groupArrivalsByPark(
  rows: ParkOpsArrivalRow[],
): ParkOpsArrivalGroup[] {
  const groups = new Map<string, ParkOpsArrivalGroup>();
  for (const row of rows) {
    const existing = groups.get(row.campgroundId);
    if (existing) {
      existing.arrivals.push(row);
      if (!existing.ownerId && row.ownerId) existing.ownerId = row.ownerId;
      continue;
    }
    groups.set(row.campgroundId, {
      campgroundId: row.campgroundId,
      ownerId: row.ownerId,
      parkName: row.parkName,
      arrivals: [row],
    });
  }
  const grouped = [...groups.values()].filter(
    (group) => group.arrivals.length > 0,
  );
  for (const group of grouped) {
    group.arrivals.sort(compareArrivalRows);
  }
  grouped.sort((a, b) => a.campgroundId.localeCompare(b.campgroundId));
  return grouped;
}

/** True only for a real YYYY-MM-DD calendar date. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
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
