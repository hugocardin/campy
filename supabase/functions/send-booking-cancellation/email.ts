/**
 * Park-cancel guest email template (#233).
 * Locales: en, fr, and es. Unknown locales fall back to en.
 */

export type EmailLocale = "en" | "fr" | "es";

export type BookingCancellationEmailInput = {
  locale: EmailLocale;
  guestName: string | null;
  parkName: string;
  siteName: string;
  locationLine: string | null;
  checkIn: string;
  lastNight: string;
  checkOut: string;
  nights: number;
  stayType: "nightly" | "seasonal";
  reason: string;
  bookingId: string;
};

function intlLocale(locale: EmailLocale): "en-CA" | "fr-CA" | "es-419" {
  if (locale === "fr") return "fr-CA";
  if (locale === "es") return "es-419";
  return "en-CA";
}

function pickLocale<T>(
  locale: EmailLocale,
  copy: { en: T; fr: T; es: T },
): T {
  return copy[locale];
}

function formatDay(isoDate: string, locale: EmailLocale): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function resolveCancellationEmailLocale(
  value: string | null | undefined,
): EmailLocale {
  if (value === "fr" || value === "es" || value === "en") return value;
  return "en";
}

/** profiles.preferred_locale, then booking confirmation_locale, then en. */
export function resolveCancellationRecipientLocale(
  preferredLocale: string | null | undefined,
  confirmationLocale: string | null | undefined,
): EmailLocale {
  if (
    preferredLocale === "en" ||
    preferredLocale === "fr" ||
    preferredLocale === "es"
  ) {
    return preferredLocale;
  }
  return resolveCancellationEmailLocale(confirmationLocale);
}

export function buildBookingCancellationEmail(
  input: BookingCancellationEmailInput,
): { subject: string; html: string; text: string } {
  const locale = input.locale;
  const greeting = input.guestName
    ? pickLocale(locale, {
        en: `Hi ${input.guestName},`,
        fr: `Bonjour ${input.guestName},`,
        es: `Hola ${input.guestName},`,
      })
    : pickLocale(locale, { en: "Hi,", fr: "Bonjour,", es: "Hola," });

  const subject = pickLocale(locale, {
    en: `Your booking at ${input.parkName} was cancelled`,
    fr: `Votre réservation à ${input.parkName} a été annulée`,
    es: `Su reserva en ${input.parkName} fue cancelada`,
  });

  const intro = pickLocale(locale, {
    en: `${input.parkName} cancelled your booking.`,
    fr: `${input.parkName} a annulé votre réservation.`,
    es: `${input.parkName} canceló su reserva.`,
  });

  const dates =
    input.stayType === "seasonal"
      ? pickLocale(locale, {
          en: `${formatDay(input.checkIn, locale)} to ${formatDay(input.lastNight, locale)}`,
          fr: `du ${formatDay(input.checkIn, locale)} au ${formatDay(input.lastNight, locale)}`,
          es: `del ${formatDay(input.checkIn, locale)} al ${formatDay(input.lastNight, locale)}`,
        })
      : pickLocale(locale, {
          en: `${formatDay(input.checkIn, locale)} to ${formatDay(input.checkOut, locale)} (${input.nights} night${input.nights === 1 ? "" : "s"})`,
          fr: `du ${formatDay(input.checkIn, locale)} au ${formatDay(input.checkOut, locale)} (${input.nights} nuit${input.nights === 1 ? "" : "s"})`,
          es: `del ${formatDay(input.checkIn, locale)} al ${formatDay(input.checkOut, locale)} (${input.nights} noche${input.nights === 1 ? "" : "s"})`,
        });

  const reasonLabel = pickLocale(locale, {
    en: "Reason",
    fr: "Motif",
    es: "Motivo",
  });
  const siteLabel = pickLocale(locale, {
    en: "Site",
    fr: "Emplacement",
    es: "Sitio",
  });
  const datesLabel = pickLocale(locale, {
    en: "Dates",
    fr: "Dates",
    es: "Fechas",
  });
  const parkLabel = pickLocale(locale, {
    en: "Campground",
    fr: "Camping",
    es: "Camping",
  });

  const text = [
    greeting,
    "",
    intro,
    "",
    `${parkLabel}: ${input.parkName}`,
    input.locationLine ? input.locationLine : null,
    `${siteLabel}: ${input.siteName}`,
    `${datesLabel}: ${dates}`,
    `${reasonLabel}: ${input.reason}`,
    "",
    pickLocale(locale, {
      en: `Booking id: ${input.bookingId}`,
      fr: `N° de réservation : ${input.bookingId}`,
      es: `N.º de reserva: ${input.bookingId}`,
    }),
  ]
    .filter((line) => line != null)
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="${locale}">
  <body>
    <p>${escapeHtml(greeting)}</p>
    <p>${escapeHtml(intro)}</p>
    <p><strong>${escapeHtml(parkLabel)}:</strong> ${escapeHtml(input.parkName)}</p>
    ${
      input.locationLine
        ? `<p>${escapeHtml(input.locationLine)}</p>`
        : ""
    }
    <p><strong>${escapeHtml(siteLabel)}:</strong> ${escapeHtml(input.siteName)}</p>
    <p><strong>${escapeHtml(datesLabel)}:</strong> ${escapeHtml(dates)}</p>
    <p><strong>${escapeHtml(reasonLabel)}:</strong> ${escapeHtml(input.reason)}</p>
    <p>${escapeHtml(
      pickLocale(locale, {
        en: `Booking id: ${input.bookingId}`,
        fr: `N° de réservation : ${input.bookingId}`,
        es: `N.º de reserva: ${input.bookingId}`,
      }),
    )}</p>
  </body>
</html>`;

  return { subject, html, text };
}
