/**
 * #235: email for site-move and guest-cancellation events.
 * Soft-fail: booking changes never undo on mail errors.
 *
 * Pin: supabase/config.toml → [functions.send-notification-email] verify_jwt = true
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import {
  buildNotificationEmail,
  localeForNotificationRecipient,
  type NotificationEmailEvent,
} from "./email.ts";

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

function isSendableEmail(email: string | null | undefined): email is string {
  if (email == null) return false;
  const trimmed = email.trim();
  if (!trimmed.includes("@")) return false;
  if (trimmed.toLowerCase().endsWith(".invalid")) return false;
  return true;
}

function isEvent(value: unknown): value is NotificationEmailEvent {
  return value === "booking_moved_site" || value === "guest_cancelled_booking";
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "method_not_allowed" });
  }
  if (!isAuthorized(req)) {
    return json(403, { ok: false, error: "service_role_required" });
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json(500, { ok: false, error: "misconfigured" });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  const record = body as {
    event_key?: unknown;
    booking_id?: unknown;
    recipient_user_id?: unknown;
  };
  if (
    !isEvent(record.event_key) ||
    !isUuid(record.booking_id) ||
    !isUuid(record.recipient_user_id)
  ) {
    return json(400, { ok: false, error: "invalid_request" });
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: allowed, error: prefError } = await admin.rpc(
    "notification_channel_enabled",
    {
      p_user_id: record.recipient_user_id,
      p_event_key: record.event_key,
      p_channel: "email",
    },
  );
  if (prefError) {
    console.error("[send-notification-email] preference check failed", prefError);
    return json(502, { ok: false, error: "pref_failed", retryable: true });
  }
  if (allowed !== true) {
    return json(200, { ok: true, skipped: "channel_off" });
  }

  const loadedProfile = await admin
    .from("profiles")
    .select("email, full_name, deleted_at, notification_preferences, preferred_locale")
    .eq("id", record.recipient_user_id)
    .maybeSingle();
  let profile: {
    email: string | null;
    full_name: string | null;
    deleted_at: string | null;
    notification_preferences: unknown;
    preferred_locale?: string | null;
  } | null = loadedProfile.data as {
    email: string | null;
    full_name: string | null;
    deleted_at: string | null;
    notification_preferences: unknown;
    preferred_locale?: string | null;
  } | null;
  let profileError = loadedProfile.error;
  if (
    profileError &&
    /preferred_locale/i.test(
      `${profileError.message ?? ""} ${profileError.details ?? ""}`,
    )
  ) {
    const fallback = await admin
      .from("profiles")
      .select("email, full_name, deleted_at, notification_preferences")
      .eq("id", record.recipient_user_id)
      .maybeSingle();
    profile = fallback.data as typeof profile;
    profileError = fallback.error;
  }
  if (profileError) {
    return json(502, { ok: false, error: "profile_failed", retryable: true });
  }
  if (!profile || profile.deleted_at || !isSendableEmail(profile.email)) {
    return json(200, { ok: true, skipped: "no_email" });
  }

  const { data: booking, error: bookingError } = await admin
    .from("bookings")
    .select(
      `
      id,
      user_id,
      confirmation_locale,
      profiles ( full_name, deleted_at ),
      sites ( name, campgrounds ( name ) )
    `,
    )
    .eq("id", record.booking_id)
    .maybeSingle();
  if (bookingError || !booking) {
    return json(bookingError ? 502 : 404, {
      ok: false,
      error: bookingError ? "booking_failed" : "not_found",
      retryable: Boolean(bookingError),
    });
  }

  const row = booking as unknown as {
    id: string;
    user_id: string | null;
    confirmation_locale: string | null;
    profiles: { full_name: string | null; deleted_at: string | null } | null;
    sites: { name: string | null; campgrounds: { name: string | null } | null } | null;
  };

  let fromSite = "";
  let toSite = row.sites?.name?.trim() || "Site";
  let moveId = "";
  if (record.event_key === "booking_moved_site") {
    const { data: move } = await admin
      .from("booking_site_moves")
      .select("id, from_site_id, to_site_id")
      .eq("booking_id", record.booking_id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (typeof move?.id === "string") moveId = move.id;
    const ids = [move?.from_site_id, move?.to_site_id].filter(
      (id): id is string => typeof id === "string",
    );
    if (ids.length > 0) {
      const { data: sites } = await admin
        .from("sites")
        .select("id, name")
        .in("id", ids);
      const names = new Map(
        (sites ?? []).map((site) => [
          site.id as string,
          ((site.name as string | null) ?? "").trim(),
        ]),
      );
      if (typeof move?.from_site_id === "string") {
        fromSite = names.get(move.from_site_id) || "";
      }
      if (typeof move?.to_site_id === "string") {
        toSite = names.get(move.to_site_id) || toSite;
      }
    }
  }

  if (!RESEND_API_KEY) {
    console.warn("[send-notification-email] RESEND_API_KEY missing — skipped");
    return json(503, {
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    });
  }

  const guestDeleted = Boolean(row.profiles?.deleted_at);
  const content = buildNotificationEmail({
    eventKey: record.event_key,
    locale: localeForNotificationRecipient({
      preferredLocale:
        typeof (profile as { preferred_locale?: unknown }).preferred_locale ===
        "string"
          ? ((profile as { preferred_locale?: string }).preferred_locale ?? null)
          : null,
      confirmationLocale:
        record.recipient_user_id === row.user_id
          ? row.confirmation_locale
          : null,
      notificationPreferences: profile.notification_preferences,
    }),
    recipientName:
      typeof profile.full_name === "string" ? profile.full_name.trim() || null : null,
    parkName: row.sites?.campgrounds?.name?.trim() || "Campground",
    siteName: row.sites?.name?.trim() || "Site",
    fromSite,
    toSite,
    guestName: guestDeleted ? null : row.profiles?.full_name?.trim() || null,
    bookingId: row.id,
  });

  let resendRes: Response;
  try {
    resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key":
          record.event_key === "booking_moved_site" && moveId
            ? `${record.event_key}/${row.id}/${moveId}/${record.recipient_user_id}`
            : `${record.event_key}/${row.id}/${record.recipient_user_id}`,
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: [profile.email.trim()],
        subject: content.subject,
        html: content.html,
        text: content.text,
      }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (err) {
    console.error("[send-notification-email] Resend fetch failed", err);
    return json(502, { ok: false, error: "resend_failed", retryable: true });
  }
  if (!resendRes.ok) {
    const resendBody = await resendRes.json().catch(() => ({}));
    console.error("[send-notification-email] Resend error", {
      status: resendRes.status,
      body: resendBody,
    });
    return json(502, { ok: false, error: "resend_failed", retryable: true });
  }
  return json(200, { ok: true, booking_id: row.id });
});
