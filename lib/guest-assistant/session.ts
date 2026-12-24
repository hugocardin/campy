import "server-only";

import { signedInProfileLiveStatus } from "@/lib/auth-live-session";
import { createClient } from "@/lib/supabase/server";
import { isGuestAssistantJsonObject } from "@/lib/guest-assistant/json-body";
import { guestAssistantSessionGate } from "@/lib/guest-assistant/session-gate";

export async function readGuestAssistantJson(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  try {
    const body: unknown = await request.json();
    if (!isGuestAssistantJsonObject(body)) return { ok: false };
    return { ok: true, body };
  } catch {
    return { ok: false };
  }
}

export async function requireGuestAssistant() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const profileLive = user
    ? await signedInProfileLiveStatus(supabase)
    : "missing";
  const gate = guestAssistantSessionGate({
    userId: user?.id ?? null,
    profileLive: user ? profileLive : "missing",
  });
  if (!gate.ok) {
    return { ok: false as const, status: gate.status, code: gate.code };
  }
  return { ok: true as const, supabase, userId: user!.id };
}
