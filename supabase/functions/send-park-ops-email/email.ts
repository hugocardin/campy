/**
 * Park-ops booking notification templates (#196 slice 2).
 * Locales: en, fr, and es. Unknown locales fall back in resolveParkOpsEmailLocale.
 */

import type { ParkOpsArrivalRow, ParkOpsEmailLocale } from "./notify.ts";

export type OwnerBookingNotificationInput = {
  locale: ParkOpsEmailLocale;
  recipientName: string | null;
  parkName: string;
  siteName: string;
  guestName: string | null;
  guestEmail: string | null;
  checkIn: string;
  checkOut: string;
  nights: number;
  totalPrice: number | string;
  currency: string;
  bookingId: string;
  adultCount: number | null;
  childAges: number[];
  petCount: number | null;
  guestCount: number | null;
};

export type ArrivalsDigestInput = {
  locale: ParkOpsEmailLocale;
  recipientName: string | null;
  parkName: string;
  digestDate: string;
  arrivals: ParkOpsArrivalRow[];
};

function intlLocale(locale: ParkOpsEmailLocale): "en-CA" | "fr-CA" | "es-419" {
  if (locale === "fr") return "fr-CA";
  if (locale === "es") return "es-419";
  return "en-CA";
}

function pickLocale<T>(
  locale: ParkOpsEmailLocale,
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

function formatDay(isoDate: string, locale: ParkOpsEmailLocale): string {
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

function formatMoney(
  amount: number | string,
  currency: string,
  locale: ParkOpsEmailLocale,
): string {
  const n = typeof amount === "number" ? amount : Number(amount);
  const code = /^[A-Z]{3}$/i.test(currency) ? currency.toUpperCase() : "CAD";
  if (!Number.isFinite(n)) return String(amount);
  return new Intl.NumberFormat(intlLocale(locale), {
    style: "currency",
    currency: code,
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function greeting(
  locale: ParkOpsEmailLocale,
  name: string | null,
): string {
  if (name) {
    return pickLocale(locale, {
      en: `Hi ${name},`,
      fr: `Bonjour ${name},`,
      es: `Hola ${name},`,
    });
  }
  return pickLocale(locale, { en: "Hi,", fr: "Bonjour,", es: "Hola," });
}

function partyLine(
  locale: ParkOpsEmailLocale,
  input: {
    adultCount: number | null;
    childAges: number[];
    petCount: number | null;
    guestCount: number | null;
  },
): string {
  const adults =
    input.adultCount ??
    (input.guestCount != null
      ? Math.max(0, input.guestCount - input.childAges.length)
      : null);
  const parts: string[] = [];
  if (adults != null) {
    parts.push(
      pickLocale(locale, {
        en: `${adults} adult${adults === 1 ? "" : "s"}`,
        fr: `${adults} adulte${adults === 1 ? "" : "s"}`,
        es: `${adults} adulto${adults === 1 ? "" : "s"}`,
      }),
    );
  }
  if (input.childAges.length > 0) {
    const ages = input.childAges.join(", ");
    const n = input.childAges.length;
    parts.push(
      pickLocale(locale, {
        en: `${n} child${n === 1 ? "" : "ren"} (${ages})`,
        fr: `${n} enfant${n === 1 ? "" : "s"} (${ages})`,
        es: `${n} niño${n === 1 ? "" : "s"} (${ages})`,
      }),
    );
  }
  if (input.petCount != null && input.petCount > 0) {
    const n = input.petCount;
    parts.push(
      pickLocale(locale, {
        en: `${n} pet${n === 1 ? "" : "s"}`,
        fr: `${n} ${n === 1 ? "animal" : "animaux"}`,
        es: `${n} mascota${n === 1 ? "" : "s"}`,
      }),
    );
  }
  if (parts.length === 0) {
    return pickLocale(locale, {
      en: "Not specified",
      fr: "Non précisé",
      es: "No especificado",
    });
  }
  return parts.join(" · ");
}

function guestLabel(
  locale: ParkOpsEmailLocale,
  name: string | null,
  email: string | null,
): string {
  if (name && email) return `${name} <${email}>`;
  if (name) return name;
  if (email) return email;
  return pickLocale(locale, {
    en: "Guest (deleted account)",
    fr: "Invité (compte supprimé)",
    es: "Huésped (cuenta eliminada)",
  });
}

export function buildOwnerBookingNotificationEmail(
  input: OwnerBookingNotificationInput,
): { subject: string; html: string; text: string } {
  const subject = pickLocale(input.locale, {
    en: `New confirmed booking — ${input.parkName}`,
    fr: `Nouvelle réservation confirmée — ${input.parkName}`,
    es: `Nueva reserva confirmada — ${input.parkName}`,
  });
  const intro = pickLocale(input.locale, {
    en: "A booking was confirmed for your park.",
    fr: "Une réservation a été confirmée pour votre camping.",
    es: "Se confirmó una reserva para su camping.",
  });
  const labels = pickLocale(input.locale, {
    en: {
      park: "Park",
      site: "Site",
      guest: "Guest",
      checkIn: "Check-in",
      checkOut: "Check-out",
      nights: "Nights",
      party: "Party",
      total: "Total",
      ref: "Booking ref",
      footer: "Open the Bookings tab to prepare for arrival.",
    },
    fr: {
      park: "Camping",
      site: "Emplacement",
      guest: "Invité",
      checkIn: "Arrivée",
      checkOut: "Départ",
      nights: "Nuits",
      party: "Groupe",
      total: "Total",
      ref: "Réf. réservation",
      footer: "Consultez l’onglet Réservations pour préparer l’arrivée.",
    },
    es: {
      park: "Camping",
      site: "Sitio",
      guest: "Huésped",
      checkIn: "Llegada",
      checkOut: "Salida",
      nights: "Noches",
      party: "Grupo",
      total: "Total",
      ref: "Ref. de reserva",
      footer: "Abra la pestaña Reservas para preparar la llegada.",
    },
  });

  const rows: Array<[string, string]> = [
    [labels.park, input.parkName],
    [labels.site, input.siteName],
    [labels.guest, guestLabel(input.locale, input.guestName, input.guestEmail)],
    [labels.checkIn, formatDay(input.checkIn, input.locale)],
    [labels.checkOut, formatDay(input.checkOut, input.locale)],
    [labels.nights, String(input.nights)],
    [labels.party, partyLine(input.locale, input)],
    [labels.total, formatMoney(input.totalPrice, input.currency, input.locale)],
    [labels.ref, input.bookingId],
  ];

  const text = [
    greeting(input.locale, input.recipientName),
    "",
    intro,
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    labels.footer,
  ].join("\n");

  const htmlRows = rows
    .map(
      ([label, value]) =>
        `<tr><th align="left" style="padding:4px 12px 4px 0">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`,
    )
    .join("");

  const html = `<p>${escapeHtml(greeting(input.locale, input.recipientName))}</p><p>${escapeHtml(intro)}</p><table>${htmlRows}</table><p>${escapeHtml(labels.footer)}</p>`;

  return { subject, html, text };
}

export function buildArrivalsDigestEmail(
  input: ArrivalsDigestInput,
): { subject: string; html: string; text: string } {
  const dateLabel = formatDay(input.digestDate, input.locale);
  const subject = pickLocale(input.locale, {
    en: `Arrivals for ${dateLabel} — ${input.parkName}`,
    fr: `Arrivées du ${dateLabel} — ${input.parkName}`,
    es: `Llegadas del ${dateLabel} — ${input.parkName}`,
  });
  const intro = pickLocale(input.locale, {
    en: `Confirmed arrivals for ${input.parkName} on ${dateLabel}.`,
    fr: `Voici les arrivées confirmées pour ${input.parkName} le ${dateLabel}.`,
    es: `Llegadas confirmadas para ${input.parkName} el ${dateLabel}.`,
  });
  const empty = pickLocale(input.locale, {
    en: "No arrivals.",
    fr: "Aucune arrivée.",
    es: "No hay llegadas.",
  });
  const footer = pickLocale(input.locale, {
    en: "Open the Bookings tab for details.",
    fr: "Consultez l’onglet Réservations pour le détail.",
    es: "Abra la pestaña Reservas para ver el detalle.",
  });

  const lines = input.arrivals.map((row) => {
    const guest = guestLabel(
      input.locale,
      row.guestDeleted ? null : row.guestName,
      row.guestDeleted ? null : row.guestEmail,
    );
    const party = partyLine(input.locale, row);
    const stay = `${formatDay(row.checkIn, input.locale)} → ${formatDay(row.checkOut, input.locale)} (${pickLocale(input.locale, {
      en: `${row.nights} night${row.nights === 1 ? "" : "s"}`,
      fr: `${row.nights} nuit${row.nights === 1 ? "" : "s"}`,
      es: `${row.nights} noche${row.nights === 1 ? "" : "s"}`,
    })})`;
    return { site: row.siteName, guest, party, stay };
  });

  const textBody =
    lines.length === 0
      ? empty
      : lines
          .map(
            (line) =>
              `- ${line.site}: ${line.guest}; ${line.stay}; ${line.party}`,
          )
          .join("\n");

  const text = [
    greeting(input.locale, input.recipientName),
    "",
    intro,
    "",
    textBody,
    "",
    footer,
  ].join("\n");

  const htmlItems =
    lines.length === 0
      ? `<p>${escapeHtml(empty)}</p>`
      : `<ul>${lines
          .map(
            (line) =>
              `<li><strong>${escapeHtml(line.site)}</strong> — ${escapeHtml(line.guest)}<br>${escapeHtml(line.stay)}<br>${escapeHtml(line.party)}</li>`,
          )
          .join("")}</ul>`;

  const html = `<p>${escapeHtml(greeting(input.locale, input.recipientName))}</p><p>${escapeHtml(intro)}</p>${htmlItems}<p>${escapeHtml(footer)}</p>`;

  return { subject, html, text };
}
