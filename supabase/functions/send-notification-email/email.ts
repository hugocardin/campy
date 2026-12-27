/**
 * Event notification emails (#235) for site move and guest cancellation.
 * Locales: en, fr, and es.
 */

export type EmailLocale = "en" | "fr" | "es";

export type NotificationEmailEvent =
  | "booking_moved_site"
  | "guest_cancelled_booking";

function pickLocale<T>(
  locale: EmailLocale,
  copy: { en: T; fr: T; es: T },
): T {
  return copy[locale];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function resolveEmailLocale(
  value: string | null | undefined,
): EmailLocale {
  if (!value) return "en";
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "fr" || trimmed.startsWith("fr-")) return "fr";
  if (trimmed === "es" || trimmed.startsWith("es-")) return "es";
  return "en";
}

export function localeFromPreferences(value: unknown): EmailLocale {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return "en";
  }
  const prefs = value as Record<string, unknown>;
  for (const key of ["locale", "email_locale", "preferred_locale"]) {
    const candidate = prefs[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return resolveEmailLocale(candidate);
    }
  }
  return "en";
}

/** profiles.preferred_locale, then booking confirmation_locale, then prefs, then en. */
export function localeForNotificationRecipient(input: {
  preferredLocale?: string | null;
  confirmationLocale?: string | null;
  notificationPreferences?: unknown;
}): EmailLocale {
  if (
    input.preferredLocale === "en" ||
    input.preferredLocale === "fr" ||
    input.preferredLocale === "es"
  ) {
    return input.preferredLocale;
  }
  if (
    input.confirmationLocale === "en" ||
    input.confirmationLocale === "fr" ||
    input.confirmationLocale === "es"
  ) {
    return input.confirmationLocale;
  }
  return localeFromPreferences(input.notificationPreferences);
}

export function buildNotificationEmail(input: {
  eventKey: NotificationEmailEvent;
  locale: EmailLocale;
  recipientName: string | null;
  parkName: string;
  siteName: string;
  fromSite: string;
  toSite: string;
  guestName: string | null;
  bookingId: string;
}): { subject: string; html: string; text: string } {
  const locale = input.locale;
  const greeting = input.recipientName
    ? pickLocale(locale, {
        en: `Hi ${input.recipientName},`,
        fr: `Bonjour ${input.recipientName},`,
        es: `Hola ${input.recipientName},`,
      })
    : pickLocale(locale, { en: "Hi,", fr: "Bonjour,", es: "Hola," });

  let subject: string;
  let intro: string;
  if (input.eventKey === "booking_moved_site") {
    subject = pickLocale(locale, {
      en: `Your booking at ${input.parkName} was moved to another site`,
      fr: `Votre réservation à ${input.parkName} a été déplacée`,
      es: `Su reserva en ${input.parkName} se movió a otro sitio`,
    });
    intro = pickLocale(locale, {
      en: `${input.parkName} moved your stay from ${input.fromSite || "your previous site"} to ${input.toSite || input.siteName}.`,
      fr: `${input.parkName} a déplacé votre séjour de ${input.fromSite || "votre emplacement précédent"} vers ${input.toSite || input.siteName}.`,
      es: `${input.parkName} movió su estadía de ${input.fromSite || "su sitio anterior"} a ${input.toSite || input.siteName}.`,
    });
  } else {
    subject = pickLocale(locale, {
      en: `A guest cancelled a booking at ${input.parkName}`,
      fr: `Un voyageur a annulé une réservation à ${input.parkName}`,
      es: `Un huésped canceló una reserva en ${input.parkName}`,
    });
    intro = pickLocale(locale, {
      en: `${input.guestName || "A guest"} cancelled ${input.siteName} at ${input.parkName}.`,
      fr: `${input.guestName || "Un voyageur"} a annulé ${input.siteName} à ${input.parkName}.`,
      es: `${input.guestName || "Un huésped"} canceló ${input.siteName} en ${input.parkName}.`,
    });
  }

  const bookingLine = pickLocale(locale, {
    en: `Booking id: ${input.bookingId}`,
    fr: `N° de réservation : ${input.bookingId}`,
    es: `N.º de reserva: ${input.bookingId}`,
  });

  const text = [greeting, "", intro, "", bookingLine].join("\n");
  const html = `<!DOCTYPE html>
<html lang="${locale}">
  <body>
    <p>${escapeHtml(greeting)}</p>
    <p>${escapeHtml(intro)}</p>
    <p>${escapeHtml(bookingLine)}</p>
  </body>
</html>`;
  return { subject, html, text };
}
