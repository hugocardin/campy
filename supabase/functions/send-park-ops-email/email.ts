/**
 * Park-ops booking notification templates (#196 slice 2).
 * Locales: en and fr only.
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

function intlLocale(locale: ParkOpsEmailLocale): "en-CA" | "fr-CA" {
  return locale === "fr" ? "fr-CA" : "en-CA";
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
  if (name) return locale === "fr" ? `Bonjour ${name},` : `Hi ${name},`;
  return locale === "fr" ? "Bonjour," : "Hi,";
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
  const fr = locale === "fr";
  const adults =
    input.adultCount ??
    (input.guestCount != null
      ? Math.max(0, input.guestCount - input.childAges.length)
      : null);
  const parts: string[] = [];
  if (adults != null) {
    parts.push(
      fr
        ? `${adults} adulte${adults === 1 ? "" : "s"}`
        : `${adults} adult${adults === 1 ? "" : "s"}`,
    );
  }
  if (input.childAges.length > 0) {
    const ages = input.childAges.join(", ");
    parts.push(
      fr
        ? `${input.childAges.length} enfant${input.childAges.length === 1 ? "" : "s"} (${ages})`
        : `${input.childAges.length} child${input.childAges.length === 1 ? "" : "ren"} (${ages})`,
    );
  }
  if (input.petCount != null && input.petCount > 0) {
    parts.push(
      fr
        ? `${input.petCount} ${input.petCount === 1 ? "animal" : "animaux"}`
        : `${input.petCount} pet${input.petCount === 1 ? "" : "s"}`,
    );
  }
  if (parts.length === 0) return fr ? "Non précisé" : "Not specified";
  return parts.join(fr ? " · " : " · ");
}

function guestLabel(
  locale: ParkOpsEmailLocale,
  name: string | null,
  email: string | null,
): string {
  if (name && email) return `${name} <${email}>`;
  if (name) return name;
  if (email) return email;
  return locale === "fr" ? "Invité (compte supprimé)" : "Guest (deleted account)";
}

export function buildOwnerBookingNotificationEmail(
  input: OwnerBookingNotificationInput,
): { subject: string; html: string; text: string } {
  const fr = input.locale === "fr";
  const subject = fr
    ? `Nouvelle réservation confirmée — ${input.parkName}`
    : `New confirmed booking — ${input.parkName}`;
  const intro = fr
    ? "Une réservation a été confirmée pour votre camping."
    : "A booking was confirmed for your park.";
  const labels = fr
    ? {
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
      }
    : {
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
      };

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
  const fr = input.locale === "fr";
  const dateLabel = formatDay(input.digestDate, input.locale);
  const subject = fr
    ? `Arrivées du ${dateLabel} — ${input.parkName}`
    : `Arrivals for ${dateLabel} — ${input.parkName}`;
  const intro = fr
    ? `Voici les arrivées confirmées pour ${input.parkName} le ${dateLabel}.`
    : `Confirmed arrivals for ${input.parkName} on ${dateLabel}.`;
  const empty = fr ? "Aucune arrivée." : "No arrivals.";
  const footer = fr
    ? "Consultez l’onglet Réservations pour le détail."
    : "Open the Bookings tab for details.";

  const lines = input.arrivals.map((row) => {
    const guest = guestLabel(
      input.locale,
      row.guestDeleted ? null : row.guestName,
      row.guestDeleted ? null : row.guestEmail,
    );
    const party = partyLine(input.locale, row);
    const stay = fr
      ? `${formatDay(row.checkIn, input.locale)} → ${formatDay(row.checkOut, input.locale)} (${row.nights} nuit${row.nights === 1 ? "" : "s"})`
      : `${formatDay(row.checkIn, input.locale)} → ${formatDay(row.checkOut, input.locale)} (${row.nights} night${row.nights === 1 ? "" : "s"})`;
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
