import { findNotificationEvent } from "@/lib/notifications/registry";

export type NotificationLocale = "en" | "fr" | "es";

export type NotificationPayload = Record<string, string>;

type Copy = { title: string; body: string };

const COPY: Record<
  string,
  Record<NotificationLocale, (payload: NotificationPayload) => Copy>
> = {
  parkCancelledBooking: {
    en: (p) => ({
      title: "The park cancelled your booking",
      body: p.reason
        ? `${p.parkName || "The campground"} cancelled your stay. Reason: ${p.reason}`
        : `${p.parkName || "The campground"} cancelled your stay.`,
    }),
    fr: (p) => ({
      title: "Le camping a annulé votre réservation",
      body: p.reason
        ? `${p.parkName || "Le camping"} a annulé votre séjour. Motif : ${p.reason}`
        : `${p.parkName || "Le camping"} a annulé votre séjour.`,
    }),
    es: (p) => ({
      title: "El camping canceló su reserva",
      body: p.reason
        ? `${p.parkName || "El camping"} canceló su estadía. Motivo: ${p.reason}`
        : `${p.parkName || "El camping"} canceló su estadía.`,
    }),
  },
  bookingMovedSite: {
    en: (p) => ({
      title: "Your booking was moved to another site",
      body: `${p.parkName || "The campground"} moved your stay from ${p.fromSite || "your previous site"} to ${p.toSite || "another site"}.`,
    }),
    fr: (p) => ({
      title: "Votre réservation a été déplacée",
      body: `${p.parkName || "Le camping"} a déplacé votre séjour de ${p.fromSite || "votre emplacement précédent"} vers ${p.toSite || "un autre emplacement"}.`,
    }),
    es: (p) => ({
      title: "Su reserva se movió a otro sitio",
      body: `${p.parkName || "El camping"} movió su estadía de ${p.fromSite || "su sitio anterior"} a ${p.toSite || "otro sitio"}.`,
    }),
  },
  newMessage: {
    en: (p) => ({
      title: "New message",
      body: p.parkName
        ? `You have a new message about ${p.parkName}.`
        : "You have a new message.",
    }),
    fr: (p) => ({
      title: "Nouveau message",
      body: p.parkName
        ? `Vous avez un nouveau message au sujet de ${p.parkName}.`
        : "Vous avez un nouveau message.",
    }),
    es: (p) => ({
      title: "Mensaje nuevo",
      body: p.parkName
        ? `Tiene un mensaje nuevo sobre ${p.parkName}.`
        : "Tiene un mensaje nuevo.",
    }),
  },
  newBooking: {
    en: (p) => ({
      title: "New booking",
      body: `${p.guestName || "A guest"} booked ${p.siteName || "a site"} at ${p.parkName || "your campground"}.`,
    }),
    fr: (p) => ({
      title: "Nouvelle réservation",
      body: `${p.guestName || "Un voyageur"} a réservé ${p.siteName || "un emplacement"} à ${p.parkName || "votre camping"}.`,
    }),
    es: (p) => ({
      title: "Nueva reserva",
      body: `${p.guestName || "Un huésped"} reservó ${p.siteName || "un sitio"} en ${p.parkName || "su camping"}.`,
    }),
  },
  guestCancelledBooking: {
    en: (p) => ({
      title: "A guest cancelled a booking",
      body: `${p.guestName || "A guest"} cancelled ${p.siteName || "a site"} at ${p.parkName || "your campground"}.`,
    }),
    fr: (p) => ({
      title: "Un voyageur a annulé une réservation",
      body: `${p.guestName || "Un voyageur"} a annulé ${p.siteName || "un emplacement"} à ${p.parkName || "votre camping"}.`,
    }),
    es: (p) => ({
      title: "Un huésped canceló una reserva",
      body: `${p.guestName || "Un huésped"} canceló ${p.siteName || "un sitio"} en ${p.parkName || "su camping"}.`,
    }),
  },
};

export function normalizeNotificationLocale(
  value: string | null | undefined,
): NotificationLocale {
  if (!value) return "en";
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "fr" || trimmed.startsWith("fr-")) return "fr";
  if (trimmed === "es" || trimmed.startsWith("es-")) return "es";
  return "en";
}

export function payloadFromUnknown(value: unknown): NotificationPayload {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: NotificationPayload = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "string" && raw.trim()) out[key] = raw.trim();
  }
  return out;
}

export function renderNotificationCopy(input: {
  eventKey: string;
  locale: string | null | undefined;
  payload: unknown;
  registryCopyKey?: string;
}): Copy {
  const locale = normalizeNotificationLocale(input.locale);
  const event = findNotificationEvent(input.eventKey);
  const copyKey = input.registryCopyKey ?? event?.copyKey ?? input.eventKey;
  const templates = COPY[copyKey];
  const payload = payloadFromUnknown(input.payload);
  if (!templates) {
    return {
      title: locale === "fr" ? "Notification" : locale === "es" ? "Notificación" : "Notification",
      body:
        locale === "fr"
          ? "Vous avez une nouvelle notification."
          : locale === "es"
            ? "Tiene una notificación nueva."
            : "You have a new notification.",
    };
  }
  return templates[locale](payload);
}
