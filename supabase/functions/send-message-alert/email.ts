/**
 * New-message alert templates (#191 slice 2).
 * Locales: en, fr, and es.
 */

import type { MessageAlertLocale } from "./notify.ts";

export type MessageAlertEmailInput = {
  locale: MessageAlertLocale;
  recipientName: string | null;
  parkName: string;
  senderName: string | null;
  preview: string;
  inbox: "guest" | "park";
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pickLocale<T>(
  locale: MessageAlertLocale,
  copy: { en: T; fr: T; es: T },
): T {
  return copy[locale];
}

function greeting(
  locale: MessageAlertLocale,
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

export function buildMessageAlertEmail(
  input: MessageAlertEmailInput,
): { subject: string; html: string; text: string } {
  const parkName =
    input.parkName.trim() ||
    pickLocale(input.locale, {
      en: "Campground",
      fr: "Camping",
      es: "Camping",
    });
  const sender =
    input.senderName?.trim() ||
    pickLocale(input.locale, {
      en: "A Campy correspondent",
      fr: "Un correspondant Campy",
      es: "Un corresponsal de Campy",
    });
  const subject = pickLocale(input.locale, {
    en: `New message — ${parkName}`,
    fr: `Nouveau message — ${parkName}`,
    es: `Nuevo mensaje — ${parkName}`,
  });
  const intro = pickLocale(input.locale, {
    en: `${sender} sent a message about ${parkName}.`,
    fr: `${sender} a envoyé un message au sujet de ${parkName}.`,
    es: `${sender} envió un mensaje sobre ${parkName}.`,
  });
  const previewLabel = pickLocale(input.locale, {
    en: "Preview",
    fr: "Aperçu",
    es: "Vista previa",
  });
  const footer =
    input.inbox === "guest"
      ? pickLocale(input.locale, {
          en: "Open Messages in your Campy account to reply.",
          fr: "Ouvrez Messagerie dans votre compte Campy pour répondre.",
          es: "Abra Mensajes en su cuenta de Campy para responder.",
        })
      : pickLocale(input.locale, {
          en: "Open the park Messages tab to reply.",
          fr: "Ouvrez l’onglet Messages du camping pour répondre.",
          es: "Abra la pestaña Mensajes del camping para responder.",
        });
  const hello = greeting(input.locale, input.recipientName);
  const preview = input.preview.trim();

  const text = [hello, "", intro, "", `${previewLabel}: ${preview}`, "", footer]
    .join("\n");

  const html = `<p>${escapeHtml(hello)}</p>
<p>${escapeHtml(intro)}</p>
<p><strong>${escapeHtml(previewLabel)}:</strong> ${escapeHtml(preview)}</p>
<p>${escapeHtml(footer)}</p>`;

  return { subject, html, text };
}
