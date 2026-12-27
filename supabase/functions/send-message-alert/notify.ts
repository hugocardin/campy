/**
 * New-message email recipient helpers (#191 slice 2).
 * Pure: preference, locale, sendable email, recipient selection.
 * No Deno or Supabase imports so Node tests can load this file.
 */

export type MessageAlertLocale = "en" | "fr" | "es";

export const MESSAGE_ALERT_ADMIN_ROLE_CODES = [
  "admin",
  "platform_admin",
] as const;

export type MessageAlertRecipientSource = {
  id: string;
  email: string | null;
  fullName: string | null;
  deletedAt: string | null;
  notificationPreferences: unknown;
  preferredLocale?: string | null;
  emailOnNewMessage: boolean | null;
  roleCode: string | null;
};

export type MessageAlertRecipient = {
  id: string;
  email: string;
  fullName: string | null;
  locale: MessageAlertLocale;
  inbox: "guest" | "park";
  /** Legacy #191 flag. Used only when notification_channel_enabled is unavailable. */
  emailOnNewMessage: boolean | null;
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

/** Missing / non-boolean / true → send. Exact false → skip. */
export function wantsMessageAlert(value: boolean | null | undefined): boolean {
  return value !== false;
}

function localeFromUnknown(value: unknown): MessageAlertLocale | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "fr" || trimmed.startsWith("fr-")) return "fr";
  if (trimmed === "es" || trimmed.startsWith("es-")) return "es";
  if (trimmed === "en" || trimmed.startsWith("en-")) return "en";
  return null;
}

/** Recipient stored locale if present; otherwise en. */
export function resolveMessageAlertLocale(
  notificationPreferences: unknown,
  preferredLocale?: string | null,
): MessageAlertLocale {
  const fromProfile = localeFromUnknown(preferredLocale);
  if (fromProfile) return fromProfile;
  if (
    notificationPreferences != null &&
    typeof notificationPreferences === "object" &&
    !Array.isArray(notificationPreferences)
  ) {
    const prefs = notificationPreferences as Record<string, unknown>;
    const stored =
      localeFromUnknown(prefs.locale) ??
      localeFromUnknown(prefs.email_locale) ??
      localeFromUnknown(prefs.preferred_locale);
    if (stored) return stored;
  }
  return "en";
}

/** Missing-column only: column name plus a schema-miss signal. */
export function isMissingEmailPrefColumn(error: {
  code?: string;
  message?: string;
  details?: string | null;
}): boolean {
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.code ?? ""}`;
  if (!/email_on_new_message/i.test(text)) return false;
  return (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    /could not find/i.test(text) ||
    /does not exist/i.test(text)
  );
}

/** 429 and 5xx retry; other 4xx do not. 409 retries only when concurrent. */
export function retryableResendStatus(
  status: number,
  bodyName?: unknown,
): boolean {
  if (status === 409) return bodyName === "concurrent_idempotent_requests";
  if (status === 429 || status >= 500) return true;
  if (status >= 400 && status < 500) return false;
  return true;
}

export function roleCodeFromJoin(raw: unknown): string | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    const first = raw[0];
    if (first && typeof first === "object" && "code" in first) {
      const code = (first as { code?: unknown }).code;
      return typeof code === "string" ? code : null;
    }
    return null;
  }
  if (typeof raw === "object" && "code" in raw) {
    const code = (raw as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

export function truncateMessagePreview(body: string, max = 140): string {
  const trimmed = body.trim().replace(/\s+/g, " ");
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Guest sender → park owner plus campground admins.
 * Park-manager sender → the thread guest.
 * Always skips the sender, deleted rows, and unsendable emails.
 * Opt-outs are applied later by notification_channel_enabled so a critical
 * new_message event can still email a user who turned the legacy flag off.
 */
export function selectMessageAlertRecipients(input: {
  senderUserId: string;
  senderIsGuest: boolean;
  guest: MessageAlertRecipientSource | null;
  owner: MessageAlertRecipientSource | null;
  admins: MessageAlertRecipientSource[];
}): MessageAlertRecipient[] {
  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  const out: MessageAlertRecipient[] = [];

  const consider = (
    row: MessageAlertRecipientSource | null,
    inbox: "guest" | "park",
  ) => {
    if (!row) return;
    if (row.id === input.senderUserId) return;
    if (row.deletedAt) return;
    if (!isSendableEmail(row.email)) return;
    const email = row.email.trim();
    const emailKey = email.toLowerCase();
    if (seenIds.has(row.id) || seenEmails.has(emailKey)) return;
    seenIds.add(row.id);
    seenEmails.add(emailKey);
    out.push({
      id: row.id,
      email,
      fullName: row.fullName?.trim() || null,
      locale: resolveMessageAlertLocale(
        row.notificationPreferences,
        row.preferredLocale,
      ),
      inbox,
      emailOnNewMessage: row.emailOnNewMessage,
    });
  };

  if (input.senderIsGuest) {
    consider(input.owner, "park");
    for (const admin of input.admins) consider(admin, "park");
    return out;
  }

  consider(input.guest, "guest");
  return out;
}
