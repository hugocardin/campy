import "server-only";

import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/is-uuid";
import type { SiteRef } from "@/lib/park-ops-assistant/csv";
import { isAssistantJsonObject } from "@/lib/park-ops-assistant/json-body";

export async function readAssistantJson(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false }> {
  try {
    const body: unknown = await request.json();
    if (!isAssistantJsonObject(body)) return { ok: false };
    return { ok: true, body };
  } catch {
    return { ok: false };
  }
}

export async function requireAssistantPark(campgroundId: string) {
  if (!isUuid(campgroundId)) {
    return { ok: false as const, status: 400, code: "invalid_campground" };
  }
  const auth = await requireParkOps({ campgroundId });
  if (!auth.success) {
    return { ok: false as const, status: 403, code: "forbidden" };
  }
  const supabase = await createClient();
  return { ok: true as const, supabase, userId: auth.data.userId };
}

export async function listAssistantSites(
  supabase: Awaited<ReturnType<typeof createClient>>,
  campgroundId: string,
): Promise<SiteRef[]> {
  const { data, error } = await supabase
    .from("sites")
    .select("id, name")
    .eq("campground_id", campgroundId)
    .order("name");
  if (error) throw error;
  return (data ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name),
  }));
}
