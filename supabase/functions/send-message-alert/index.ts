/**
 * #191 slice 2: email the other party when a guest or park manager posts.
 *
 * Invoked with the service_role JWT after a successful send. Soft-fail:
 * message send never blocks on mail errors.
 *
 * Pin: supabase/config.toml → [functions.send-message-alert] verify_jwt = true
 *
 * Secrets: RESEND_API_KEY, optional RESEND_FROM, optional
 * BOOKING_CONFIRMATION_INVOKE_SECRET (same header as guest confirmation).
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { buildMessageAlertEmail } from "./email.ts";
import {
  isMissingEmailPrefColumn,
  retryableResendStatus,
  roleCodeFromJoin,
  selectMessageAlertRecipients,
  truncateMessagePreview,
  wantsMessageAlert,
  type MessageAlertRecipient,
  type MessageAlertRecipientSource,
} from "./notify.ts";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY")?.trim() ?? "";
const RESEND_FROM =
  Deno.env.get("RESEND_FROM")?.trim() || "Campy <onboarding@resend.dev>";
const INVOKE_SECRET =
  Deno.env.get("BOOKING_CONFIRMATION_INVOKE_SECRET")?.trim() ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const RESEND_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 1000;
const PROFILE_SELECT_WITH_PREF =
  "id, email, full_name, deleted_at, notification_preferences, preferred_locale, email_on_new_message, user_roles(code)";
const PROFILE_SELECT_WITHOUT_PREF =
  "id, email, full_name, deleted_at, notification_preferences, preferred_locale, user_roles(code)";
const PROFILE_SELECT_WITHOUT_LOCALE =
  "id, email, full_name, deleted_at, notification_preferences, email_on_new_message, user_roles(code)";
const PROFILE_SELECT_LEGACY =
  "id, email, full_name, deleted_at, notification_preferences, user_roles(code)";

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

function isMissingPreferredLocaleColumn(error: {
  code?: string;
  message?: string;
  details?: string | null;
}): boolean {
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.code ?? ""}`;
  if (!/preferred_locale/i.test(text)) return false;
  return (
    error.code === "PGRST204" ||
    error.code === "42703" ||
    /could not find/i.test(text) ||
    /does not exist/i.test(text)
  );
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function mapProfileSource(
  raw: unknown,
  prefPresent: boolean,
): MessageAlertRecipientSource | null {
  if (raw == null || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  const pref = prefPresent ? row.email_on_new_message : true;
  return {
    id: row.id,
    email: typeof row.email === "string" ? row.email : null,
    fullName: typeof row.full_name === "string" ? row.full_name : null,
    deletedAt: typeof row.deleted_at === "string" ? row.deleted_at : null,
    notificationPreferences: row.notification_preferences,
    preferredLocale:
      typeof row.preferred_locale === "string" ? row.preferred_locale : null,
    emailOnNewMessage: typeof pref === "boolean" ? pref : true,
    roleCode: roleCodeFromJoin(row.user_roles),
  };
}

async function loadProfile(
  admin: AdminClient,
  userId: string,
): Promise<MessageAlertRecipientSource | null> {
  const withPref = await admin
    .from("profiles")
    .select(PROFILE_SELECT_WITH_PREF)
    .eq("id", userId)
    .maybeSingle();
  if (!withPref.error) {
    return mapProfileSource(withPref.data, true);
  }
  if (isMissingPreferredLocaleColumn(withPref.error)) {
    const withoutLocale = await admin
      .from("profiles")
      .select(PROFILE_SELECT_WITHOUT_LOCALE)
      .eq("id", userId)
      .maybeSingle();
    if (!withoutLocale.error) {
      return mapProfileSource(withoutLocale.data, true);
    }
    if (!isMissingEmailPrefColumn(withoutLocale.error)) throw withoutLocale.error;
    const legacy = await admin
      .from("profiles")
      .select(PROFILE_SELECT_LEGACY)
      .eq("id", userId)
      .maybeSingle();
    if (legacy.error) throw legacy.error;
    return mapProfileSource(legacy.data, false);
  }
  if (!isMissingEmailPrefColumn(withPref.error)) throw withPref.error;
  const withoutPref = await admin
    .from("profiles")
    .select(PROFILE_SELECT_WITHOUT_PREF)
    .eq("id", userId)
    .maybeSingle();
  if (!withoutPref.error) {
    return mapProfileSource(withoutPref.data, false);
  }
  if (!isMissingPreferredLocaleColumn(withoutPref.error)) throw withoutPref.error;
  const legacy = await admin
    .from("profiles")
    .select(PROFILE_SELECT_LEGACY)
    .eq("id", userId)
    .maybeSingle();
  if (legacy.error) throw legacy.error;
  return mapProfileSource(legacy.data, false);
}

async function loadAdminSources(
  admin: AdminClient,
): Promise<MessageAlertRecipientSource[]> {
  const { data: roles, error: roleError } = await admin
    .from("user_roles")
    .select("id, code")
    .in("code", ["admin", "platform_admin"]);
  if (roleError) throw roleError;
  const roleIds = (roles ?? [])
    .map((row) => (row as { id?: unknown }).id)
    .filter((id): id is number => typeof id === "number");
  if (roleIds.length === 0) return [];

  let prefPresent = true;
  const probe = await admin
    .from("profiles")
    .select("email_on_new_message")
    .limit(1);
  if (probe.error) {
    if (!isMissingEmailPrefColumn(probe.error)) throw probe.error;
    prefPresent = false;
  }

  let select = prefPresent
    ? PROFILE_SELECT_WITH_PREF
    : PROFILE_SELECT_WITHOUT_PREF;
  const sources: MessageAlertRecipientSource[] = [];
  for (let from = 0; from < 20_000; from += PAGE_SIZE) {
    const loaded = await admin
      .from("profiles")
      .select(select)
      .in("role_id", roleIds)
      .is("deleted_at", null)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    let data: unknown[] | null = loaded.data;
    let error = loaded.error;
    if (error && isMissingPreferredLocaleColumn(error)) {
      select = prefPresent
        ? PROFILE_SELECT_WITHOUT_LOCALE
        : PROFILE_SELECT_LEGACY;
      const fallback = await admin
        .from("profiles")
        .select(select)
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
      const mapped = mapProfileSource(raw, prefPresent);
      if (mapped) sources.push(mapped);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return sources;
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
    console.error("[send-message-alert] Resend fetch failed", err);
    return { ok: false, error: "resend_failed", retryable: true };
  }

  const resendBody = await resendRes.json().catch(() => ({}));
  if (!resendRes.ok) {
    console.error("[send-message-alert] Resend error", {
      status: resendRes.status,
      body: resendBody,
    });
    if (resendRes.status === 409) {
      const name = (resendBody as { name?: unknown }).name;
      return {
        ok: false,
        error: "resend_idempotency_conflict",
        retryable: retryableResendStatus(resendRes.status, name),
      };
    }
    return {
      ok: false,
      error: "resend_failed",
      retryable: retryableResendStatus(resendRes.status),
    };
  }
  return { ok: true };
}

async function handleMessageAlert(
  admin: AdminClient,
  messageId: string,
): Promise<Response> {
  const { data, error } = await admin
    .from("messages")
    .select(
      `
      id,
      body,
      sender_user_id,
      thread_id,
      message_threads (
        id,
        guest_user_id,
        campground_id,
        campgrounds ( id, name, owner_id )
      )
    `,
    )
    .eq("id", messageId)
    .maybeSingle();
  if (error) {
    console.error("[send-message-alert] message load failed", error);
    return json(502, { ok: false, error: "load_failed", retryable: true });
  }
  if (!data) return json(404, { ok: false, error: "not_found" });

  const row = data as unknown as {
    id: string;
    body: string;
    sender_user_id: string;
    thread_id: string;
    message_threads: {
      id: string;
      guest_user_id: string;
      campground_id: string;
      campgrounds: {
        id: string;
        name: string | null;
        owner_id: string | null;
      } | null;
    } | null;
  };

  const thread = row.message_threads;
  if (!thread) {
    return json(404, { ok: false, error: "thread_not_found" });
  }

  const senderIsGuest = row.sender_user_id === thread.guest_user_id;
  let guest: MessageAlertRecipientSource | null = null;
  let owner: MessageAlertRecipientSource | null = null;
  let admins: MessageAlertRecipientSource[] = [];
  let sender: MessageAlertRecipientSource | null = null;

  try {
    sender = await loadProfile(admin, row.sender_user_id);
    if (senderIsGuest) {
      const park = thread.campgrounds;
      [owner, admins] = await Promise.all([
        park?.owner_id ? loadProfile(admin, park.owner_id) : Promise.resolve(null),
        loadAdminSources(admin),
      ]);
    } else {
      guest = await loadProfile(admin, thread.guest_user_id);
    }
  } catch (err) {
    console.error("[send-message-alert] recipient load failed", err);
    return json(502, { ok: false, error: "load_failed", retryable: true });
  }

  const selected: MessageAlertRecipient[] = selectMessageAlertRecipients({
    senderUserId: row.sender_user_id,
    senderIsGuest,
    guest,
    owner,
    admins,
  });
  const recipients: MessageAlertRecipient[] = [];
  for (const recipient of selected) {
    const { data: allowed, error: prefError } = await admin.rpc(
      "notification_channel_enabled",
      {
        p_user_id: recipient.id,
        p_event_key: "new_message",
        p_channel: "email",
      },
    );
    if (prefError) {
      // Schema not applied yet: keep the #191 email_on_new_message filter.
      if (!wantsMessageAlert(recipient.emailOnNewMessage)) continue;
      recipients.push(recipient);
      continue;
    }
    if (allowed === true) recipients.push(recipient);
  }

  if (recipients.length === 0) {
    return json(200, {
      ok: true,
      skipped: "no_recipients",
      message_id: row.id,
    });
  }

  if (!RESEND_API_KEY) {
    console.warn(
      "[send-message-alert] RESEND_API_KEY missing — message alert skipped",
    );
    return json(503, {
      ok: false,
      error: "resend_not_configured",
      retryable: true,
    });
  }

  const parkName = thread.campgrounds?.name?.trim() || "Campground";
  const senderDeleted = Boolean(sender?.deletedAt);
  const senderName = senderDeleted ? null : sender?.fullName ?? null;
  const preview = truncateMessagePreview(row.body ?? "");

  let sent = 0;
  let failed = 0;
  let lastError: string | null = null;
  let anyRetryable = false;
  for (const recipient of recipients) {
    const content = buildMessageAlertEmail({
      locale: recipient.locale,
      recipientName: recipient.fullName,
      parkName,
      senderName,
      preview,
      inbox: recipient.inbox,
    });
    const result = await sendResendEmail({
      to: recipient.email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      idempotencyKey: `message-alert/${row.id}/${recipient.id}`,
    });
    if (result.ok) sent += 1;
    else {
      failed += 1;
      lastError = result.error;
      anyRetryable ||= result.retryable;
    }
  }

  if (failed > 0) {
    return json(502, {
      ok: false,
      error: lastError ?? "resend_failed",
      retryable: anyRetryable,
      message_id: row.id,
      sent,
      failed,
    });
  }

  return json(200, {
    ok: true,
    message_id: row.id,
    sent,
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
    console.error("[send-message-alert] missing SUPABASE_URL / SERVICE_ROLE");
    return json(500, { ok: false, error: "misconfigured" });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }

  const record = body as { message_id?: unknown };
  if (!isUuid(record.message_id)) {
    return json(400, { ok: false, error: "invalid_message_id" });
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    return await handleMessageAlert(admin, record.message_id);
  } catch (err) {
    console.error("[send-message-alert] unexpected throw", err);
    return json(502, { ok: false, error: "unexpected", retryable: true });
  }
});
