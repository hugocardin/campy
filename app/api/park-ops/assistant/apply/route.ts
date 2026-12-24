import { applyWrote, previewCanApply } from "@/lib/park-ops-assistant/apply-gate";
import { PARK_OPS_CSV_MAX_ROWS } from "@/lib/park-ops-assistant/limits";
import {
  readAssistantJson,
  requireAssistantPark,
} from "@/lib/park-ops-assistant/session";

export const runtime = "nodejs";

function blocked(preview: unknown) {
  return Response.json(
    { ok: false, code: "preview_blocked", preview },
    { status: 409 },
  );
}

export async function POST(request: Request) {
  const parsed = await readAssistantJson(request);
  if (!parsed.ok) {
    return Response.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const body = parsed.body as {
    campgroundId?: string;
    kind?: string;
    rows?: unknown;
  };
  const campgroundId = body.campgroundId ?? "";
  const gate = await requireAssistantPark(campgroundId);
  if (!gate.ok) {
    return Response.json({ ok: false, code: gate.code }, { status: gate.status });
  }
  if (!Array.isArray(body.rows)) {
    return Response.json({ ok: false, code: "rows_required" }, { status: 400 });
  }
  if (body.rows.length === 0 || body.rows.length > PARK_OPS_CSV_MAX_ROWS) {
    return Response.json({ ok: false, code: "too_many_rows" }, { status: 400 });
  }

  if (body.kind === "pricing") {
    const preview = await gate.supabase.rpc("preview_bulk_site_pricing_rules", {
      p_campground_id: campgroundId,
      p_rows: body.rows,
    });
    if (preview.error) {
      return Response.json(
        { ok: false, code: "preview_failed", details: preview.error.message },
        { status: 400 },
      );
    }
    if (!previewCanApply(preview.data)) {
      return blocked(preview.data);
    }
    const applied = await gate.supabase.rpc("apply_bulk_site_pricing_rules", {
      p_campground_id: campgroundId,
      p_rows: body.rows,
    });
    if (applied.error) {
      return Response.json(
        { ok: false, code: "apply_failed", details: applied.error.message },
        { status: 400 },
      );
    }
    if (!applyWrote(applied.data)) {
      return blocked(applied.data);
    }
    return Response.json({ ok: true, result: applied.data });
  }

  if (body.kind === "availability") {
    const preview = await gate.supabase.rpc(
      "preview_bulk_site_availability_blocks",
      {
        p_campground_id: campgroundId,
        p_ops: body.rows,
      },
    );
    if (preview.error) {
      return Response.json(
        { ok: false, code: "preview_failed", details: preview.error.message },
        { status: 400 },
      );
    }
    if (!previewCanApply(preview.data)) {
      return blocked(preview.data);
    }
    const applied = await gate.supabase.rpc(
      "apply_bulk_site_availability_blocks",
      {
        p_campground_id: campgroundId,
        p_ops: body.rows,
      },
    );
    if (applied.error) {
      return Response.json(
        { ok: false, code: "apply_failed", details: applied.error.message },
        { status: 400 },
      );
    }
    if (!applyWrote(applied.data)) {
      return blocked(applied.data);
    }
    return Response.json({ ok: true, result: applied.data });
  }

  return Response.json({ ok: false, code: "unknown_kind" }, { status: 400 });
}
