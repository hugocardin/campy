/**
 * D7: Send booking confirmation email via Resend after a booking is confirmed.
 *
 * Invoked with the service_role JWT only (app after simulate pay; Phase F
 * Stripe webhook later). Does not email pending holds.
 *
 * Secrets (Dashboard → Edge Functions → Secrets):
 *   RESEND_API_KEY  — required to send
 *   RESEND_FROM     — optional; default "Campy <onboarding@resend.dev>"
 *
 * Auto-injected: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

type EmailLocale = "en-CA" | "fr-CA";

type BookingRow = {
  id: string;
  check_in: string;
  check_out: string;
  nights: number;
  total_price: number | string;
  confirmation_email_sent_at: string | null;
  booking_statuses: { name: string } | null;
  profiles: { email: string | null; full_name: string | null } | null;
  sites: {
    name: string;
    campgrounds: {
      name: string;
      city: string | null;
      province: string | null;
      currency: string | null;
    } | null;
  } | null;
};

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY")?.trim() ?? "";
const RESEND_FROM =
  Deno.env.get("RESEND_FROM")?.trim() || "Campy <onboarding@resend.dev>";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Gateway already verified the JWT (`verify_jwt`). Allow only service_role —
 * do not compare raw secrets (gateway may present a verified token that is not
 * byte-identical to Deno.env SUPABASE_SERVICE_ROLE_KEY).
 */
function isServiceRoleAuth(authHeader: string | null): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length < 2) return false;
  try {
    const payloadB64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = "=".repeat((4 - (payloadB64.length % 4)) % 4);
    const payload = JSON.parse(atob(payloadB64 + pad)) as { role?: unknown };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

function normalizeLocale(value: unknown): EmailLocale {
  return value === "fr-CA" ? "fr-CA" : "en-CA";
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

/** Skip tombstones / placeholders from soft-delete anonymize. */
function isSendableGuestEmail(email: string | null | undefined): email is string {
  if (email == null) return false;
  const trimmed = email.trim();
  if (!trimmed.includes("@")) return false;
  const lower = trimmed.toLowerCase();
  if (lower.endsWith(".invalid")) return false;
  if (lower.endsWith("@no-email.invalid")) return false;
  return true;
}

function addUtcDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatDay(isoDate: string, locale: EmailLocale): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function formatMoney(
  amount: number,
  currency: string,
  locale: EmailLocale,
): string {
  const code = /^[A-Z]{3}$/i.test(currency) ? currency.toUpperCase() : "CAD";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: code,
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildEmail(input: {
  locale: EmailLocale;
  guestName: string | null;
  parkName: string;
  siteName: string;
  locationLine: string | null;
  checkIn: string;
  lastNight: string;
  nights: number;
  totalLabel: string;
  bookingId: string;
}): { subject: string; html: string; text: string } {
  const fr = input.locale === "fr-CA";
  const greeting = input.guestName
    ? fr
      ? `Bonjour ${input.guestName},`
      : `Hi ${input.guestName},`
    : fr
      ? "Bonjour,"
      : "Hi,";

  const subject = fr
    ? `Réservation confirmée — ${input.parkName}`
    : `Booking confirmed — ${input.parkName}`;

  const intro = fr
    ? "Votre réservation Campy est confirmée."
    : "Your Campy booking is confirmed.";

  const labels = fr
    ? {
        park: "Camping",
        site: "Emplacement",
        location: "Lieu",
        checkIn: "Première nuit",
        lastNight: "Dernière nuit",
        nights: "Nuits",
        total: "Total",
        ref: "Réf. réservation",
        footer: "Merci d’avoir réservé avec Campy.",
      }
    : {
        park: "Park",
        site: "Site",
        location: "Location",
        checkIn: "First night",
        lastNight: "Last night",
        nights: "Nights",
        total: "Total",
        ref: "Booking ref",
        footer: "Thanks for booking with Campy.",
      };

  const rows: Array<[string, string]> = [
    [labels.park, input.parkName],
    [labels.site, input.siteName],
  ];
  if (input.locationLine) {
    rows.push([labels.location, input.locationLine]);
  }
  rows.push(
    [labels.checkIn, formatDay(input.checkIn, input.locale)],
    [labels.lastNight, formatDay(input.lastNight, input.locale)],
    [labels.nights, String(input.nights)],
    [labels.total, input.totalLabel],
    [labels.ref, input.bookingId],
  );

  const htmlRows = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#555;vertical-align:top">${escapeHtml(k)}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(v)}</td></tr>`,
    )
    .join("");

  const html = `<!DOCTYPE html>
<html lang="${input.locale}">
<body style="font-family:system-ui,-apple-system,sans-serif;line-height:1.5;color:#111;max-width:560px;margin:0 auto;padding:24px">
  <p>${escapeHtml(greeting)}</p>
  <p>${escapeHtml(intro)}</p>
  <table style="border-collapse:collapse;margin:16px 0">${htmlRows}</table>
  <p style="color:#555">${escapeHtml(labels.footer)}</p>
</body>
</html>`;

  const text = [
    greeting,
    "",
    intro,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    labels.footer,
  ].join("\n");

  return { subject, html, text };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "method_not_allowed" });
  }

  if (!isServiceRoleAuth(req.headers.get("Authorization"))) {
    return json(403, { ok: false, error: "service_role_required" });
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error("[send-booking-confirmation] missing SUPABASE_URL / SERVICE_ROLE");
    return json(500, { ok: false, error: "misconfigured" });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }

  const record = body as { booking_id?: unknown; locale?: unknown };
  if (!isUuid(record.booking_id)) {
    return json(400, { ok: false, error: "invalid_booking_id" });
  }
  const locale = normalizeLocale(record.locale);
  const bookingId = record.booking_id;

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const { data, error } = await admin
    .from("bookings")
    .select(
      `
      id,
      check_in,
      check_out,
      nights,
      total_price,
      confirmation_email_sent_at,
      booking_statuses ( name ),
      profiles ( email, full_name ),
      sites (
        name,
        campgrounds ( name, city, province, currency )
      )
    `,
    )
    .eq("id", bookingId)
    .maybeSingle();

  if (error) {
    console.error("[send-booking-confirmation] load failed", error);
    return json(502, { ok: false, error: "load_failed" });
  }
  if (!data) {
    return json(404, { ok: false, error: "not_found" });
  }

  const row = data as unknown as BookingRow;
  const statusName = row.booking_statuses?.name ?? null;
  if (statusName !== "confirmed") {
    return json(409, {
      ok: false,
      error: "not_confirmed",
      status: statusName,
    });
  }

  if (row.confirmation_email_sent_at) {
    return json(200, {
      ok: true,
      skipped: "already_sent",
      booking_id: row.id,
      sent_at: row.confirmation_email_sent_at,
    });
  }

  const email = row.profiles?.email ?? null;
  if (!isSendableGuestEmail(email)) {
    console.warn("[send-booking-confirmation] no sendable guest email", {
      bookingId: row.id,
    });
    return json(200, {
      ok: true,
      skipped: "no_email",
      booking_id: row.id,
    });
  }

  const park = row.sites?.campgrounds;
  const siteName = row.sites?.name?.trim() || "Site";
  const parkName = park?.name?.trim() || "Campground";
  const locationParts = [park?.city, park?.province]
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter(Boolean);
  const locationLine =
    locationParts.length > 0 ? locationParts.join(", ") : null;

  const checkIn = String(row.check_in).slice(0, 10);
  const checkOut = String(row.check_out).slice(0, 10);
  const lastNight = addUtcDays(checkOut, -1);
  const nights = Number(row.nights);
  const total = Number(row.total_price);
  const currency = park?.currency ?? "CAD";
  const totalLabel = Number.isFinite(total)
    ? formatMoney(total, currency, locale)
    : String(row.total_price);

  if (!RESEND_API_KEY) {
    console.error(
      "[send-booking-confirmation] RESEND_API_KEY missing — set Edge Function secret",
    );
    return json(503, { ok: false, error: "resend_not_configured" });
  }

  const content = buildEmail({
    locale,
    guestName: row.profiles?.full_name?.trim() || null,
    parkName,
    siteName,
    locationLine,
    checkIn,
    lastNight,
    nights: Number.isFinite(nights) ? nights : 0,
    totalLabel,
    bookingId: row.id,
  });

  const resendRes = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [email.trim()],
      subject: content.subject,
      html: content.html,
      text: content.text,
    }),
  });

  const resendBody = await resendRes.json().catch(() => ({}));
  if (!resendRes.ok) {
    console.error("[send-booking-confirmation] Resend error", {
      status: resendRes.status,
      body: resendBody,
    });
    return json(502, {
      ok: false,
      error: "resend_failed",
      status: resendRes.status,
    });
  }

  const sentAt = new Date().toISOString();
  const { error: markError } = await admin
    .from("bookings")
    .update({ confirmation_email_sent_at: sentAt })
    .eq("id", row.id)
    .is("confirmation_email_sent_at", null);

  if (markError) {
    // Email already sent — log but still succeed so caller does not retry forever.
    console.error(
      "[send-booking-confirmation] sent but failed to stamp confirmation_email_sent_at",
      markError,
    );
  }

  return json(200, {
    ok: true,
    booking_id: row.id,
    resend_id:
      typeof (resendBody as { id?: unknown }).id === "string"
        ? (resendBody as { id: string }).id
        : null,
    sent_at: sentAt,
  });
});
