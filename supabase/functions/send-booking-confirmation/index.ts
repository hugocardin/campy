/**
 * D7: Send booking confirmation email via Resend after a booking is confirmed.
 *
 * Invoked with the service_role JWT (app after simulate pay; Phase F Stripe
 * webhook later). Does not email pending holds.
 *
 * Pin: supabase/config.toml → [functions.send-booking-confirmation] verify_jwt = true
 *
 * Secrets (Dashboard → Edge Functions → Secrets):
 *   RESEND_API_KEY  — required to send
 *   RESEND_FROM     — optional; default "Campy <onboarding@resend.dev>"
 *   BOOKING_CONFIRMATION_INVOKE_SECRET — optional extra header check
 *
 * Auto-injected: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";

type EmailLocale = "en" | "fr";

type BookingRow = {
  id: string;
  check_in: string;
  check_out: string;
  nights: number;
  total_price: number | string;
  confirmation_email_sent_at: string | null;
  confirmation_email_claimed_at: string | null;
  confirmation_locale: string | null;
  booking_statuses: { name: string } | null;
  profiles: {
    email: string | null;
    full_name: string | null;
    email_booking_updates: boolean | null;
  } | null;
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
const INVOKE_SECRET =
  Deno.env.get("BOOKING_CONFIRMATION_INVOKE_SECRET")?.trim() ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const CLAIM_STALE_MS = 5 * 60 * 1000;
const RESEND_TIMEOUT_MS = 10_000;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aa = enc.encode(a);
  const bb = enc.encode(b);
  if (aa.length !== bb.length) return false;
  let out = 0;
  for (let i = 0; i < aa.length; i++) out |= aa[i]! ^ bb[i]!;
  return out === 0;
}

function bearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}

function jwtRole(token: string): string | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payloadB64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const pad = "=".repeat((4 - (payloadB64.length % 4)) % 4);
    const payload = JSON.parse(atob(payloadB64 + pad)) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

/**
 * Authorize invoke:
 * 1) Optional shared secret header (works with future non-JWT API keys)
 * 2) Bearer equals injected service_role key (constant-time)
 * 3) Bearer JWT role === service_role — safe only with gateway verify_jwt
 *    (pinned in supabase/config.toml)
 */
function isAuthorized(req: Request): boolean {
  if (INVOKE_SECRET) {
    const header = req.headers.get("x-campy-booking-email-secret")?.trim() ?? "";
    if (header && timingSafeEqualString(header, INVOKE_SECRET)) return true;
  }

  const token = bearerToken(req.headers.get("Authorization"));
  if (!token) return false;

  if (
    SUPABASE_SERVICE_ROLE_KEY &&
    timingSafeEqualString(token, SUPABASE_SERVICE_ROLE_KEY)
  ) {
    return true;
  }

  // Relies on gateway verify_jwt (pinned). Reject clearly non-JWT secrets.
  if (!token.includes(".")) return false;
  return jwtRole(token) === "service_role";
}

function resolveLocale(rowLocale: string | null | undefined): EmailLocale {
  if (rowLocale === "fr" || rowLocale === "en") return rowLocale;
  return "en";
}

function intlLocale(locale: EmailLocale): "en-CA" | "fr-CA" {
  return locale === "fr" ? "fr-CA" : "en-CA";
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
function isSendableGuestEmail(
  email: string | null | undefined,
): email is string {
  if (email == null) return false;
  const trimmed = email.trim();
  if (!trimmed.includes("@")) return false;
  const lower = trimmed.toLowerCase();
  if (lower.endsWith(".invalid")) return false;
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
  return new Intl.DateTimeFormat(intlLocale(locale), {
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
  return new Intl.NumberFormat(intlLocale(locale), {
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
  checkOut: string;
  nights: number;
  totalLabel: string;
  bookingId: string;
}): { subject: string; html: string; text: string } {
  const fr = input.locale === "fr";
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
        checkIn: "Arrivée (première nuit)",
        lastNight: "Dernière nuit",
        checkOut: "Départ (matin)",
        nights: "Nuits",
        total: "Total",
        ref: "Réf. réservation",
        footer: "Merci d’avoir réservé avec Campy.",
      }
    : {
        park: "Park",
        site: "Site",
        location: "Location",
        checkIn: "Check-in (first night)",
        lastNight: "Last night",
        checkOut: "Check-out (morning)",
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
    [labels.checkOut, formatDay(input.checkOut, input.locale)],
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

const BOOKING_SELECT = `
  id,
  check_in,
  check_out,
  nights,
  total_price,
  confirmation_email_sent_at,
  confirmation_email_claimed_at,
  confirmation_locale,
  booking_statuses ( name ),
  profiles ( email, full_name, email_booking_updates ),
  sites (
    name,
    campgrounds ( name, city, province, currency )
  )
`;

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "method_not_allowed" });
  }

  if (!isAuthorized(req)) {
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
  const bookingId = record.booking_id;

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  const { data, error } = await admin
    .from("bookings")
    .select(BOOKING_SELECT)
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

  // B6: honor profiles.email_booking_updates (default true / null → send).
  if (row.profiles?.email_booking_updates === false) {
    return json(200, {
      ok: true,
      skipped: "email_pref_opt_out",
      booking_id: row.id,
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

  // Prefer an explicit body locale when the row is still NULL (create-time
  // stamp missed). Do not stamp a guessed default yet — that happens at claim
  // time with the locale we're actually about to send (locks Idempotency-Key).
  if (
    row.confirmation_locale !== "en" &&
    row.confirmation_locale !== "fr" &&
    (record.locale === "en" || record.locale === "fr")
  ) {
    row.confirmation_locale = record.locale;
  }
  const locale = resolveLocale(row.confirmation_locale);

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
    // Soft-fail only: confirm path never awaits this. D9 parks Resend setup.
    console.warn(
      "[send-booking-confirmation] RESEND_API_KEY missing — email skipped (Phase D9)",
    );
    return json(503, {
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    });
  }

  if (/onboarding@resend\.dev/i.test(RESEND_FROM)) {
    console.warn(
      "[send-booking-confirmation] RESEND_FROM is Resend sandbox (onboarding@resend.dev) — only delivers to the Resend account owner until a domain is verified",
    );
  }

  // Claim before send so concurrent invokes do not both hit Resend.
  // Also lock confirmation_locale to the language of this send so retries
  // keep a stable Resend Idempotency-Key payload.
  const claimIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
  const { data: claimed, error: claimError } = await admin
    .from("bookings")
    .update({
      confirmation_email_claimed_at: claimIso,
      confirmation_locale: locale,
    })
    .eq("id", row.id)
    .is("confirmation_email_sent_at", null)
    .or(
      `confirmation_email_claimed_at.is.null,confirmation_email_claimed_at.lt.${staleIso}`,
    )
    .select("id")
    .maybeSingle();

  if (claimError) {
    console.error("[send-booking-confirmation] claim failed", claimError);
    return json(502, {
      ok: false,
      error: "claim_failed",
      retryable: true,
    });
  }
  if (!claimed) {
    const { data: again } = await admin
      .from("bookings")
      .select("confirmation_email_sent_at, confirmation_email_claimed_at")
      .eq("id", row.id)
      .maybeSingle();
    if (again?.confirmation_email_sent_at) {
      return json(200, {
        ok: true,
        skipped: "already_sent",
        booking_id: row.id,
        sent_at: again.confirmation_email_sent_at,
      });
    }
    return json(409, {
      ok: false,
      error: "claim_in_progress",
      retryable: true,
      booking_id: row.id,
      claimed_at: again?.confirmation_email_claimed_at ?? null,
    });
  }

  async function releaseClaim(): Promise<void> {
    const { error: releaseError } = await admin
      .from("bookings")
      .update({ confirmation_email_claimed_at: null })
      .eq("id", row.id)
      .eq("confirmation_email_claimed_at", claimIso)
      .is("confirmation_email_sent_at", null);
    if (releaseError) {
      console.error("[send-booking-confirmation] claim release failed", {
        bookingId: row.id,
        releaseError,
      });
    }
  }

  const content = buildEmail({
    locale,
    guestName: row.profiles?.full_name?.trim() || null,
    parkName,
    siteName,
    locationLine,
    checkIn,
    lastNight,
    checkOut,
    nights: Number.isFinite(nights) ? nights : 0,
    totalLabel,
    bookingId: row.id,
  });

  let resendRes: Response;
  try {
    resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `booking-confirmation/${row.id}`,
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: [email.trim()],
        subject: content.subject,
        html: content.html,
        text: content.text,
      }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (err) {
    console.error("[send-booking-confirmation] Resend fetch failed", err);
    await releaseClaim();
    return json(502, { ok: false, error: "resend_failed", retryable: true });
  }

  const resendBody = await resendRes.json().catch(() => ({}));
  if (!resendRes.ok) {
    console.error("[send-booking-confirmation] Resend error", {
      status: resendRes.status,
      body: resendBody,
      name: (resendBody as { name?: unknown }).name,
    });
    await releaseClaim();
    if (resendRes.status === 409) {
      const resendName = (resendBody as { name?: unknown }).name;
      // concurrent_idempotent_requests: another in-flight send — retry later.
      // invalid_idempotent_request: payload mismatch for same key — do not retry.
      const retryable = resendName === "concurrent_idempotent_requests";
      return json(409, {
        ok: false,
        error: "resend_idempotency_conflict",
        retryable,
        name: typeof resendName === "string" ? resendName : null,
      });
    }
    return json(502, {
      ok: false,
      error: "resend_failed",
      retryable: true,
      status: resendRes.status,
    });
  }

  const sentAt = new Date().toISOString();
  // Clear last_error alongside sent_at so a prior failed attempt does not
  // linger on a successfully emailed row (#99 review).
  const { error: markError } = await admin
    .from("bookings")
    .update({
      confirmation_email_sent_at: sentAt,
      confirmation_email_last_error: null,
      confirmation_email_last_attempt_at: sentAt,
    })
    .eq("id", row.id)
    .is("confirmation_email_sent_at", null);

  if (markError) {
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
