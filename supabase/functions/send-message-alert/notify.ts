/**
 * New-message email recipient helpers (#191 slice 2).
 * Pure: preference, locale, sendable email, recipient selection.
 * No Deno or Supabase imports so Node tests can load this file.
 */

export type MessageAlertLocale = "en" | "fr";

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
  emailOnNewMessage: boolean | null;
  roleCode: string | null;
};

export type MessageAlertRecipient = {
  id: string;
  email: string;
  fullName: string | null;
  locale: MessageAlertLocale;
  inbox: "guest" | "park";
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
  if (trimmed === "en" || trimmed.startsWith("en-")) return "en";
  return null;
}

/** Recipient preference if stored; otherwise the invoke fallback, else en. */
export function resolveMessageAlertLocale(
  notificationPreferences: unknown,
  fallback: MessageAlertLocale | null,
): MessageAlertLocale {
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
  return fallback ?? "en";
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
 * Always skips the sender, deleted rows, unsendable emails, and opt-outs.
 */
export function selectMessageAlertRecipients(input: {
  senderUserId: string;
  senderIsGuest: boolean;
  guest: MessageAlertRecipientSource | null;
  owner: MessageAlertRecipientSource | null;
  admins: MessageAlertRecipientSource[];
  localeFallback: MessageAlertLocale | null;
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
    if (!wantsMessageAlert(row.emailOnNewMessage)) return;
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
        input.localeFallback,
      ),
      inbox,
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
