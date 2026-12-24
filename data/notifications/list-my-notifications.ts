import "server-only";

import {
  ActionResult,
  resultSuccess,
} from "@/lib/errors";
import { payloadFromUnknown } from "@/lib/notifications/render";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type MyNotification = {
  id: string;
  eventKey: string;
  href: string;
  payload: Record<string, string>;
  readAt: string | null;
  createdAt: string;
};

export async function listMyNotifications(
  limit = 30,
): Promise<ActionResult<MyNotification[]>> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("notifications")
      .select("id, event_key, href, payload, read_at, created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);
    if (error) return mapPostgrestError(error);
    const rows = (data ?? []).map((row) => ({
      id: String(row.id),
      eventKey: String(row.event_key),
      href: String(row.href),
      payload: payloadFromUnknown(row.payload),
      readAt: typeof row.read_at === "string" ? row.read_at : null,
      createdAt: String(row.created_at),
    }));
    return resultSuccess(rows);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function countUnreadNotifications(): Promise<number> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("count_unread_notifications");
    if (error || typeof data !== "number") return 0;
    return data;
  } catch {
    return 0;
  }
}
