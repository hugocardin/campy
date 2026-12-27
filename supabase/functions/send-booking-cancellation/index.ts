/**
 * #233: Email the guest when the park cancels a confirmed booking.
 *
 * Invoked with the service_role JWT after park_cancel_confirmed_booking.
 * Soft-fail: the app never undoes the cancellation on mail errors.
 *
 * Pin: supabase/config.toml → [functions.send-booking-cancellation] verify_jwt = true
 *
 * Secrets: RESEND_API_KEY, optional RESEND_FROM, optional
 * BOOKING_CONFIRMATION_INVOKE_SECRET (same header as guest confirmation).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import {
  buildBookingCancellationEmail,
  resolveCancellationRecipientLocale,
} from "./email.ts";

type BookingRow = {
  id: string;
  user_id: string | null;
  check_in: string;
  check_out: string;
  nights: number;
  stay_type: string | null;
  confirmation_locale: string | null;
  booking_statuses: { name: string } | null;
  profiles: {
    email: string | null;
    full_name: string | null;
    deleted_at: string | null;
    preferred_locale?: string | null;
  } | null;
  sites: {
    name: string;
    campgrounds: {
      name: string;
      city: string | null;
      province: string | null;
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
  if (!token.includes(".")) return false;
  return jwtRole(token) === "service_role";
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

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

const BOOKING_SELECT = `
  id,
  user_id,
  check_in,
  check_out,
  nights,
  stay_type,
  confirmation_locale,
  booking_statuses ( name ),
  profiles ( email, full_name, deleted_at, preferred_locale ),
  sites (
    name,
    campgrounds ( name, city, province )
  )
`;

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "method_not_allowed" });
  }
  if (!isAuthorized(req)) {
    return json(401, { ok: false, error: "unauthorized" });
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json(500, { ok: false, error: "missing_supabase_env", retryable: true });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  const bookingId =
    body && typeof body === "object"
      ? (body as { booking_id?: unknown }).booking_id
      : null;
  if (!isUuid(bookingId)) {
    return json(400, { ok: false, error: "invalid_booking_id" });
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const loaded = await admin
    .from("bookings")
    .select(BOOKING_SELECT)
    .eq("id", bookingId)
    .maybeSingle();
  let data: unknown = loaded.data;
  let error = loaded.error;
  if (error && /preferred_locale/i.test(`${error.message ?? ""} ${error.details ?? ""}`)) {
    const fallback = await admin
      .from("bookings")
      .select(BOOKING_SELECT.replace(", preferred_locale", ""))
      .eq("id", bookingId)
      .maybeSingle();
    data = fallback.data;
    error = fallback.error;
  }
  if (error) {
    console.error("[send-booking-cancellation] booking load failed", error);
    return json(502, { ok: false, error: "booking_load_failed", retryable: true });
  }
  const row = data as BookingRow | null;
  if (!row) {
    return json(404, { ok: false, error: "booking_not_found" });
  }
  if (row.booking_statuses?.name !== "cancelled") {
    return json(409, {
      ok: false,
      error: "not_cancelled",
      status: row.booking_statuses?.name ?? null,
    });
  }

  const { data: cancelRow, error: cancelError } = await admin
    .from("booking_cancellations")
    .select("actor_role, reason")
    .eq("booking_id", bookingId)
    .maybeSingle();
  if (cancelError) {
    console.error("[send-booking-cancellation] audit load failed", cancelError);
    return json(502, { ok: false, error: "audit_load_failed", retryable: true });
  }
  if (!cancelRow || cancelRow.actor_role === "guest") {
    return json(200, {
      ok: true,
      skipped: "not_park_cancel",
      booking_id: bookingId,
    });
  }
  const reason =
    typeof cancelRow.reason === "string" ? cancelRow.reason.trim() : "";
  if (!reason) {
    return json(409, { ok: false, error: "missing_reason" });
  }

  // Park cancel is a critical event (#235): always email unless a platform
  // admin disabled the event. Confirmation-email opt-out does not apply.
  if (typeof row.user_id === "string") {
    const { data: allowed, error: prefError } = await admin.rpc(
      "notification_channel_enabled",
      {
        p_user_id: row.user_id,
        p_event_key: "park_cancelled_booking",
        p_channel: "email",
      },
    );
    if (!prefError && allowed !== true) {
      return json(200, {
        ok: true,
        skipped: "event_disabled",
        booking_id: bookingId,
      });
    }
  }
  if (row.profiles?.deleted_at) {
    return json(200, {
      ok: true,
      skipped: "guest_deleted",
      booking_id: bookingId,
    });
  }

  const email = row.profiles?.email ?? null;
  if (!isSendableGuestEmail(email)) {
    return json(200, { ok: true, skipped: "no_email", booking_id: bookingId });
  }

  if (!RESEND_API_KEY) {
    console.warn(
      "[send-booking-cancellation] RESEND_API_KEY missing — email skipped",
    );
    return json(503, {
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    });
  }

  const locale = resolveCancellationRecipientLocale(
    row.profiles?.preferred_locale,
    row.confirmation_locale,
  );
  const park = row.sites?.campgrounds;
  const locationParts = [park?.city, park?.province]
    .map((p) => (typeof p === "string" ? p.trim() : ""))
    .filter(Boolean);
  const checkIn = String(row.check_in).slice(0, 10);
  const checkOut = String(row.check_out).slice(0, 10);
  const content = buildBookingCancellationEmail({
    locale,
    guestName: row.profiles?.full_name?.trim() || null,
    parkName: park?.name?.trim() || "Campground",
    siteName: row.sites?.name?.trim() || "Site",
    locationLine: locationParts.length > 0 ? locationParts.join(", ") : null,
    checkIn,
    lastNight: addUtcDays(checkOut, -1),
    checkOut,
    nights: Number(row.nights) || 0,
    stayType: row.stay_type === "seasonal" ? "seasonal" : "nightly",
    reason,
    bookingId: row.id,
  });

  let resendRes: Response;
  try {
    resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `booking-cancellation/${row.id}`,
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
    console.error("[send-booking-cancellation] Resend fetch failed", err);
    return json(502, { ok: false, error: "resend_failed", retryable: true });
  }

  if (!resendRes.ok) {
    const resendBody = await resendRes.json().catch(() => ({}));
    console.error("[send-booking-cancellation] Resend error", {
      status: resendRes.status,
      body: resendBody,
    });
    return json(502, {
      ok: false,
      error: "resend_failed",
      retryable: true,
      status: resendRes.status,
    });
  }

  return json(200, { ok: true, booking_id: bookingId, locale });
});
