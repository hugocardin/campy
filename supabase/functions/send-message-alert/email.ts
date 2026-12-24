/**
 * New-message alert templates (#191 slice 2).
 * Locales: en and fr only.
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

function greeting(
  locale: MessageAlertLocale,
  name: string | null,
): string {
  if (name) return locale === "fr" ? `Bonjour ${name},` : `Hi ${name},`;
  return locale === "fr" ? "Bonjour," : "Hi,";
}

export function buildMessageAlertEmail(
  input: MessageAlertEmailInput,
): { subject: string; html: string; text: string } {
  const fr = input.locale === "fr";
  const parkName = input.parkName.trim() || (fr ? "Camping" : "Campground");
  const sender =
    input.senderName?.trim() ||
    (fr ? "Un correspondant Campy" : "A Campy correspondent");
  const subject = fr
    ? `Nouveau message — ${parkName}`
    : `New message — ${parkName}`;
  const intro = fr
    ? `${sender} a envoyé un message au sujet de ${parkName}.`
    : `${sender} sent a message about ${parkName}.`;
  const previewLabel = fr ? "Aperçu" : "Preview";
  const footer = input.inbox === "guest"
    ? fr
      ? "Ouvrez Messagerie dans votre compte Campy pour répondre."
      : "Open Messages in your Campy account to reply."
    : fr
      ? "Ouvrez l’onglet Messages du camping pour répondre."
      : "Open the park Messages tab to reply.";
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
