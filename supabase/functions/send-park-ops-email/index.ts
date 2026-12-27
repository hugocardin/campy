/**
 * #196 slice 2: park owner / admin booking notification + daily arrivals digest.
 *
 * Modes:
 *   { mode: "booking_confirmed", booking_id }
 *   { mode: "arrivals_digest", digest_date? }
 *
 * Invoked with the service_role JWT. Soft-fail: confirm and cron never block
 * on mail errors. Does not send the guest confirmation email.
 *
 * Pin: supabase/config.toml → [functions.send-park-ops-email] verify_jwt = true
 *
 * Secrets: RESEND_API_KEY, optional RESEND_FROM, optional
 * BOOKING_CONFIRMATION_INVOKE_SECRET (same header as guest confirmation).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  buildArrivalsDigestEmail,
  buildOwnerBookingNotificationEmail,
} from "./email.ts";
import {
  calendarDateInTimeZone,
  groupArrivalsByPark,
  isCalendarDate,
  OPERATOR_FALLBACK_TIME_ZONE,
  parseChildAges,
  roleCodeFromJoin,
  selectParkOpsRecipients,
  type ParkOpsArrivalRow,
  type ParkOpsRecipient,
  type ParkOpsRecipientSource,
} from "./notify.ts";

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
const PAGE_SIZE = 1000;

type AdminClient = SupabaseClient;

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

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

async function sendResendEmail(input: {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
}): Promise<{ ok: true } | { ok: false; error: string; retryable: boolean }> {
  let resendRes: Response;
  try {
    resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: [input.to],
        subject: input.subject,
        html: input.html,
        text: input.text,
      }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (err) {
    console.error("[send-park-ops-email] Resend fetch failed", err);
    return { ok: false, error: "resend_failed", retryable: true };
  }

  const resendBody = await resendRes.json().catch(() => ({}));
  if (!resendRes.ok) {
    console.error("[send-park-ops-email] Resend error", {
      status: resendRes.status,
      body: resendBody,
    });
    if (resendRes.status === 409) {
      const name = (resendBody as { name?: unknown }).name;
      return {
        ok: false,
        error: "resend_idempotency_conflict",
        retryable: name === "concurrent_idempotent_requests",
      };
    }
    return { ok: false, error: "resend_failed", retryable: true };
  }
  return { ok: true };
}

function mapProfileSource(raw: unknown): ParkOpsRecipientSource | null {
  if (raw == null || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  return {
    id: row.id,
    email: typeof row.email === "string" ? row.email : null,
    fullName: typeof row.full_name === "string" ? row.full_name : null,
    deletedAt: typeof row.deleted_at === "string" ? row.deleted_at : null,
    notificationPreferences: row.notification_preferences,
    preferredLocale:
      typeof row.preferred_locale === "string" ? row.preferred_locale : null,
    roleCode: roleCodeFromJoin(row.user_roles),
  };
}

async function loadAdminSources(
  admin: AdminClient,
): Promise<ParkOpsRecipientSource[]> {
  const { data: roles, error: roleError } = await admin
    .from("user_roles")
    .select("id, code")
    .in("code", ["admin", "platform_admin"]);
  if (roleError) throw roleError;
  const roleIds = (roles ?? [])
    .map((row) => (row as { id?: unknown }).id)
    .filter((id): id is number => typeof id === "number");
  if (roleIds.length === 0) return [];

  const sources: ParkOpsRecipientSource[] = [];
  for (let from = 0; from < 20_000; from += PAGE_SIZE) {
    const loaded = await admin
      .from("profiles")
      .select(
        "id, email, full_name, deleted_at, notification_preferences, preferred_locale, user_roles(code)",
      )
      .in("role_id", roleIds)
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    let data: unknown[] | null = loaded.data;
    let error = loaded.error;
    if (
      error &&
      /preferred_locale/i.test(`${error.message ?? ""} ${error.details ?? ""}`)
    ) {
      const fallback = await admin
        .from("profiles")
        .select(
          "id, email, full_name, deleted_at, notification_preferences, user_roles(code)",
        )
        .in("role_id", roleIds)
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);
      data = fallback.data;
      error = fallback.error;
    }
    if (error) throw error;
    const rows = data ?? [];
    for (const raw of rows) {
      const mapped = mapProfileSource(raw);
      if (mapped) sources.push(mapped);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return sources;
}

async function loadOwnerSource(
  admin: AdminClient,
  ownerId: string | null,
): Promise<ParkOpsRecipientSource | null> {
  if (!ownerId) return null;
  const loaded = await admin
    .from("profiles")
    .select(
      "id, email, full_name, deleted_at, notification_preferences, preferred_locale, user_roles(code)",
    )
    .eq("id", ownerId)
    .maybeSingle();
  let data: unknown = loaded.data;
  let error = loaded.error;
  if (
    error &&
    /preferred_locale/i.test(`${error.message ?? ""} ${error.details ?? ""}`)
  ) {
    const fallback = await admin
      .from("profiles")
      .select(
        "id, email, full_name, deleted_at, notification_preferences, user_roles(code)",
      )
      .eq("id", ownerId)
      .maybeSingle();
    data = fallback.data;
    error = fallback.error;
  }
  if (error) throw error;
  return mapProfileSource(data);
}

async function loadRecipientsForPark(
  admin: AdminClient,
  ownerId: string | null,
  admins?: ParkOpsRecipientSource[],
): Promise<ParkOpsRecipient[]> {
  const [owner, adminSources] = await Promise.all([
    loadOwnerSource(admin, ownerId),
    admins ? Promise.resolve(admins) : loadAdminSources(admin),
  ]);
  return selectParkOpsRecipients({ owner, admins: adminSources });
}

const BOOKING_SELECT = `
  id,
  check_in,
  check_out,
  nights,
  total_price,
  guest_count,
  adult_count,
  child_ages,
  pet_count,
  owner_notification_sent_at,
  owner_notification_claimed_at,
  booking_statuses ( name ),
  profiles ( email, full_name, deleted_at ),
  sites (
    name,
    campground_id,
    campgrounds ( id, name, owner_id, currency )
  )
`;

type BookingNotifyRow = {
  id: string;
  check_in: string;
  check_out: string;
  nights: number | string;
  total_price: number | string;
  guest_count: number | string | null;
  adult_count: number | string | null;
  child_ages: unknown;
  pet_count: number | string | null;
  owner_notification_sent_at: string | null;
  owner_notification_claimed_at: string | null;
  booking_statuses: { name: string } | null;
  profiles: {
    email: string | null;
    full_name: string | null;
    deleted_at: string | null;
  } | null;
  sites: {
    name: string | null;
    campground_id: string | null;
    campgrounds: {
      id: string;
      name: string | null;
      owner_id: string | null;
      currency: string | null;
    } | null;
  } | null;
};

async function handleBookingConfirmed(
  admin: AdminClient,
  bookingId: string,
): Promise<Response> {
  const { data, error } = await admin
    .from("bookings")
    .select(BOOKING_SELECT)
    .eq("id", bookingId)
    .maybeSingle();
  if (error) {
    console.error("[send-park-ops-email] booking load failed", error);
    return json(502, { ok: false, error: "load_failed", retryable: true });
  }
  if (!data) return json(404, { ok: false, error: "not_found" });

  const row = data as unknown as BookingNotifyRow;
  if ((row.booking_statuses?.name ?? null) !== "confirmed") {
    return json(409, {
      ok: false,
      error: "not_confirmed",
      status: row.booking_statuses?.name ?? null,
    });
  }
  if (row.owner_notification_sent_at) {
    return json(200, {
      ok: true,
      skipped: "already_sent",
      booking_id: row.id,
    });
  }

  if (!RESEND_API_KEY) {
    console.warn(
      "[send-park-ops-email] RESEND_API_KEY missing — owner notification skipped",
    );
    return json(503, {
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    });
  }

  const park = row.sites?.campgrounds;
  const campgroundId = park?.id ?? row.sites?.campground_id ?? null;
  if (!campgroundId) {
    return json(200, {
      ok: true,
      skipped: "no_park",
      booking_id: row.id,
    });
  }

  let recipients: ParkOpsRecipient[];
  try {
    recipients = await loadRecipientsForPark(admin, park?.owner_id ?? null);
  } catch (err) {
    console.error("[send-park-ops-email] recipient load failed", err);
    return json(502, { ok: false, error: "load_failed", retryable: true });
  }

  const allowedRecipients: ParkOpsRecipient[] = [];
  for (const recipient of recipients) {
    const { data: allowed, error: prefError } = await admin.rpc(
      "notification_channel_enabled",
      {
        p_user_id: recipient.id,
        p_event_key: "new_booking",
        p_channel: "email",
      },
    );
    if (prefError) {
      allowedRecipients.push(recipient);
      continue;
    }
    if (allowed === true) allowedRecipients.push(recipient);
  }
  recipients = allowedRecipients;

  if (recipients.length === 0) {
    const sentAt = new Date().toISOString();
    await admin
      .from("bookings")
      .update({
        owner_notification_sent_at: sentAt,
        owner_notification_claimed_at: null,
      })
      .eq("id", row.id)
      .is("owner_notification_sent_at", null);
    return json(200, {
      ok: true,
      skipped: "no_recipients",
      booking_id: row.id,
    });
  }

  const claimIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
  const { data: claimed, error: claimError } = await admin
    .from("bookings")
    .update({ owner_notification_claimed_at: claimIso })
    .eq("id", row.id)
    .is("owner_notification_sent_at", null)
    .or(
      `owner_notification_claimed_at.is.null,owner_notification_claimed_at.lt.${staleIso}`,
    )
    .select("id")
    .maybeSingle();

  if (claimError) {
    console.error("[send-park-ops-email] claim failed", claimError);
    return json(502, { ok: false, error: "claim_failed", retryable: true });
  }
  if (!claimed) {
    const { data: again } = await admin
      .from("bookings")
      .select("owner_notification_sent_at, owner_notification_claimed_at")
      .eq("id", row.id)
      .maybeSingle();
    if (again?.owner_notification_sent_at) {
      return json(200, {
        ok: true,
        skipped: "already_sent",
        booking_id: row.id,
      });
    }
    return json(409, {
      ok: false,
      error: "claim_in_progress",
      retryable: true,
      booking_id: row.id,
    });
  }

  async function releaseClaim(): Promise<void> {
    const { error: releaseError } = await admin
      .from("bookings")
      .update({ owner_notification_claimed_at: null })
      .eq("id", row.id)
      .eq("owner_notification_claimed_at", claimIso)
      .is("owner_notification_sent_at", null);
    if (releaseError) {
      console.error("[send-park-ops-email] claim release failed", releaseError);
    }
  }

  const guestDeleted = Boolean(row.profiles?.deleted_at);
  const guestName = guestDeleted
    ? null
    : row.profiles?.full_name?.trim() || null;
  const guestEmail = guestDeleted ? null : row.profiles?.email ?? null;
  const nights = asFiniteNumber(row.nights) ?? 0;
  const parkName = park?.name?.trim() || "Campground";
  const siteName = row.sites?.name?.trim() || "Site";
  const currency = park?.currency ?? "CAD";

  let sent = 0;
  let failed = 0;
  let lastError: string | null = null;
  for (const recipient of recipients) {
    const content = buildOwnerBookingNotificationEmail({
      locale: recipient.locale,
      recipientName: recipient.fullName,
      parkName,
      siteName,
      guestName,
      guestEmail,
      checkIn: String(row.check_in).slice(0, 10),
      checkOut: String(row.check_out).slice(0, 10),
      nights,
      totalPrice: row.total_price,
      currency,
      bookingId: row.id,
      adultCount: asFiniteNumber(row.adult_count),
      childAges: parseChildAges(row.child_ages),
      petCount: asFiniteNumber(row.pet_count),
      guestCount: asFiniteNumber(row.guest_count),
    });
    const result = await sendResendEmail({
      to: recipient.email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      idempotencyKey: `owner-booking/${row.id}/${recipient.id}`,
    });
    if (result.ok) sent += 1;
    else {
      failed += 1;
      lastError = result.error;
    }
  }

  if (failed > 0) {
    await releaseClaim();
    return json(502, {
      ok: false,
      error: lastError ?? "resend_failed",
      retryable: true,
      booking_id: row.id,
      sent,
      failed,
    });
  }

  const sentAt = new Date().toISOString();
  const { error: markError } = await admin
    .from("bookings")
    .update({
      owner_notification_sent_at: sentAt,
      owner_notification_claimed_at: claimIso,
    })
    .eq("id", row.id)
    .is("owner_notification_sent_at", null);
  if (markError) {
    console.error("[send-park-ops-email] stamp failed", markError);
  }

  return json(200, {
    ok: true,
    booking_id: row.id,
    sent,
    failed,
  });
}

type ArrivalQueryRow = {
  id: string;
  check_in: string;
  check_out: string;
  nights: number | string;
  guest_count: number | string | null;
  adult_count: number | string | null;
  child_ages: unknown;
  pet_count: number | string | null;
  booking_statuses: { name: string } | { name: string }[] | null;
  profiles: {
    email: string | null;
    full_name: string | null;
    deleted_at: string | null;
  } | null;
  sites: {
    name: string | null;
    campgrounds:
      | { id: string; name: string | null; owner_id: string | null }
      | { id: string; name: string | null; owner_id: string | null }[]
      | null;
  } | null;
};

function parkFromJoin(
  value: ArrivalQueryRow["sites"] extends infer S
    ? S extends { campgrounds: infer C }
      ? C
      : never
    : never,
): { id: string; name: string | null; owner_id: string | null } | null {
  if (!value) return null;
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

function statusName(
  value: ArrivalQueryRow["booking_statuses"],
): string | null {
  if (!value) return null;
  if (Array.isArray(value)) return value[0]?.name ?? null;
  return value.name ?? null;
}

async function loadConfirmedArrivals(
  admin: AdminClient,
  digestDate: string,
): Promise<ParkOpsArrivalRow[]> {
  const { data: statusRow, error: statusError } = await admin
    .from("booking_statuses")
    .select("id")
    .eq("name", "confirmed")
    .maybeSingle();
  if (statusError) throw statusError;
  if (statusRow?.id == null) return [];

  const arrivals: ParkOpsArrivalRow[] = [];
  for (let from = 0; from < 50_000; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("bookings")
      .select(
        `
        id, check_in, check_out, nights, guest_count, adult_count, child_ages, pet_count,
        booking_statuses ( name ),
        profiles ( email, full_name, deleted_at ),
        sites ( name, campgrounds ( id, name, owner_id ) )
      `,
      )
      .eq("status_id", statusRow.id)
      .eq("check_in", digestDate)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as ArrivalQueryRow[];
    for (const row of rows) {
      if (statusName(row.booking_statuses) !== "confirmed") continue;
      const park = parkFromJoin(row.sites?.campgrounds ?? null);
      if (!park?.id) continue;
      const guestDeleted = Boolean(row.profiles?.deleted_at);
      arrivals.push({
        bookingId: row.id,
        campgroundId: park.id,
        ownerId: typeof park.owner_id === "string" ? park.owner_id : null,
        parkName: park.name?.trim() || "Campground",
        siteName: row.sites?.name?.trim() || "Site",
        checkIn: String(row.check_in).slice(0, 10),
        checkOut: String(row.check_out).slice(0, 10),
        nights: asFiniteNumber(row.nights) ?? 0,
        guestName: guestDeleted
          ? null
          : row.profiles?.full_name?.trim() || null,
        guestEmail: guestDeleted ? null : row.profiles?.email ?? null,
        guestDeleted,
        adultCount: asFiniteNumber(row.adult_count),
        childAges: parseChildAges(row.child_ages),
        petCount: asFiniteNumber(row.pet_count),
        guestCount: asFiniteNumber(row.guest_count),
      });
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return arrivals;
}

function isUniqueViolation(error: { code?: string } | null): boolean {
  return error?.code === "23505";
}

async function claimDigest(
  admin: AdminClient,
  campgroundId: string,
  digestDate: string,
): Promise<"claimed" | "already_sent" | "in_progress" | "claim_failed"> {
  const claimIso = new Date().toISOString();
  const staleIso = new Date(Date.now() - CLAIM_STALE_MS).toISOString();

  const { error: insertError } = await admin
    .from("park_arrivals_digest_sends")
    .insert({
      campground_id: campgroundId,
      digest_on: digestDate,
      claimed_at: claimIso,
      last_error: null,
    });

  if (!insertError) return "claimed";
  if (!isUniqueViolation(insertError)) {
    console.error("[send-park-ops-email] digest insert claim failed", insertError);
    return "claim_failed";
  }

  const { data: claimed, error: claimError } = await admin
    .from("park_arrivals_digest_sends")
    .update({ claimed_at: claimIso, last_error: null })
    .eq("campground_id", campgroundId)
    .eq("digest_on", digestDate)
    .is("sent_at", null)
    .or(`claimed_at.is.null,claimed_at.lt.${staleIso}`)
    .select("campground_id")
    .maybeSingle();

  if (claimError) {
    console.error("[send-park-ops-email] digest claim failed", claimError);
    return "claim_failed";
  }
  if (claimed) return "claimed";

  const { data: again, error: againError } = await admin
    .from("park_arrivals_digest_sends")
    .select("sent_at, claimed_at")
    .eq("campground_id", campgroundId)
    .eq("digest_on", digestDate)
    .maybeSingle();
  if (againError) {
    console.error("[send-park-ops-email] digest claim reload failed", againError);
    return "claim_failed";
  }
  if (again?.sent_at) return "already_sent";
  return "in_progress";
}

async function handleArrivalsDigest(
  admin: AdminClient,
  digestDateInput: unknown,
): Promise<Response> {
  if (digestDateInput !== undefined && digestDateInput !== null) {
    if (!isCalendarDate(digestDateInput)) {
      return json(400, { ok: false, error: "invalid_digest_date" });
    }
  }
  const digestDate = isCalendarDate(digestDateInput)
    ? digestDateInput
    : calendarDateInTimeZone(OPERATOR_FALLBACK_TIME_ZONE, new Date());

  let arrivals: ParkOpsArrivalRow[];
  try {
    arrivals = await loadConfirmedArrivals(admin, digestDate);
  } catch (err) {
    console.error("[send-park-ops-email] arrivals load failed", err);
    return json(502, { ok: false, error: "load_failed", retryable: true });
  }

  const groups = groupArrivalsByPark(arrivals);
  if (groups.length === 0) {
    return json(200, {
      ok: true,
      digest_date: digestDate,
      parks: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      soft_failed: 0,
    });
  }

  if (!RESEND_API_KEY) {
    console.warn(
      "[send-park-ops-email] RESEND_API_KEY missing — arrivals digest skipped",
    );
    return json(200, {
      ok: true,
      digest_date: digestDate,
      parks: groups.length,
      sent: 0,
      skipped: 0,
      failed: 0,
      soft_failed: groups.length,
      error: "resend_not_configured",
    });
  }

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const softFailed = 0;
  let infraFailed = false;

  let adminSources: ParkOpsRecipientSource[];
  try {
    adminSources = await loadAdminSources(admin);
  } catch (err) {
    console.error("[send-park-ops-email] digest admin load failed", err);
    return json(502, { ok: false, error: "load_failed", retryable: true });
  }

  for (const group of groups) {
    if (group.arrivals.length === 0) {
      skipped += 1;
      continue;
    }

    const claim = await claimDigest(admin, group.campgroundId, digestDate);
    if (claim === "already_sent") {
      skipped += 1;
      continue;
    }
    if (claim === "in_progress") {
      skipped += 1;
      continue;
    }
    if (claim === "claim_failed") {
      infraFailed = true;
      continue;
    }

    let recipients: ParkOpsRecipient[];
    try {
      recipients = await loadRecipientsForPark(
        admin,
        group.ownerId,
        adminSources,
      );
    } catch (err) {
      console.error("[send-park-ops-email] digest recipients failed", err);
      infraFailed = true;
      await admin
        .from("park_arrivals_digest_sends")
        .update({ claimed_at: null, last_error: "load_failed" })
        .eq("campground_id", group.campgroundId)
        .eq("digest_on", digestDate)
        .is("sent_at", null);
      continue;
    }

    if (recipients.length === 0) {
      skipped += 1;
      await admin
        .from("park_arrivals_digest_sends")
        .update({
          sent_at: new Date().toISOString(),
          last_error: "no_recipients",
        })
        .eq("campground_id", group.campgroundId)
        .eq("digest_on", digestDate);
      continue;
    }

    let parkFailed = 0;
    let lastError: string | null = null;
    for (const recipient of recipients) {
      const content = buildArrivalsDigestEmail({
        locale: recipient.locale,
        recipientName: recipient.fullName,
        parkName: group.parkName,
        digestDate,
        arrivals: group.arrivals,
      });
      const result = await sendResendEmail({
        to: recipient.email,
        subject: content.subject,
        html: content.html,
        text: content.text,
        idempotencyKey:
          `arrivals-digest/${group.campgroundId}/${digestDate}/${recipient.id}`,
      });
      if (!result.ok) {
        parkFailed += 1;
        lastError = result.error;
      }
    }

    if (parkFailed > 0) {
      // Count the park once in `failed`. The cron folds `failed` into
      // `softFailed`, so also incrementing `softFailed` here would double-count
      // a partial-failure park.
      failed += 1;
      await admin
        .from("park_arrivals_digest_sends")
        .update({
          claimed_at: null,
          last_error: lastError ?? "resend_failed",
        })
        .eq("campground_id", group.campgroundId)
        .eq("digest_on", digestDate)
        .is("sent_at", null);
      continue;
    }

    sent += 1;
    await admin
      .from("park_arrivals_digest_sends")
      .update({
        sent_at: new Date().toISOString(),
        last_error: null,
      })
      .eq("campground_id", group.campgroundId)
      .eq("digest_on", digestDate)
      .is("sent_at", null);
  }

  if (infraFailed) {
    return json(502, {
      ok: false,
      error: "load_failed",
      retryable: true,
      digest_date: digestDate,
      parks: groups.length,
      sent,
      skipped,
      failed,
      soft_failed: softFailed,
    });
  }

  return json(200, {
    ok: true,
    digest_date: digestDate,
    parks: groups.length,
    sent,
    skipped,
    failed,
    soft_failed: softFailed,
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json(405, { ok: false, error: "method_not_allowed" });
  }
  if (!isAuthorized(req)) {
    return json(403, { ok: false, error: "service_role_required" });
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error("[send-park-ops-email] missing SUPABASE_URL / SERVICE_ROLE");
    return json(500, { ok: false, error: "misconfigured" });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }

  const record = body as {
    mode?: unknown;
    booking_id?: unknown;
    digest_date?: unknown;
  };

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  if (record.mode === "booking_confirmed") {
    if (!isUuid(record.booking_id)) {
      return json(400, { ok: false, error: "invalid_booking_id" });
    }
    try {
      return await handleBookingConfirmed(admin, record.booking_id);
    } catch (err) {
      console.error("[send-park-ops-email] booking_confirmed threw", err);
      return json(502, { ok: false, error: "unexpected", retryable: true });
    }
  }

  if (record.mode === "arrivals_digest") {
    try {
      return await handleArrivalsDigest(admin, record.digest_date);
    } catch (err) {
      console.error("[send-park-ops-email] arrivals_digest threw", err);
      return json(500, { ok: false, error: "unexpected" });
    }
  }

  return json(400, { ok: false, error: "invalid_mode" });
});
