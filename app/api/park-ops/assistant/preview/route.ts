import {
  inspectCsvUpload,
  mapCsvRows,
  parseCsv,
  validateColumnMapping,
  type CsvKind,
} from "@/lib/park-ops-assistant/csv";
import { csvMappingConfirmed } from "@/lib/park-ops-assistant/apply-gate";
import { PARK_OPS_CSV_MAX_ROWS } from "@/lib/park-ops-assistant/limits";
import {
  listAssistantSites,
  readAssistantJson,
  requireAssistantPark,
} from "@/lib/park-ops-assistant/session";

export const runtime = "nodejs";

type PreviewBody = {
  campgroundId?: string;
  kind?: string;
  rows?: unknown;
  csvText?: string;
  mapping?: Record<string, string>;
  mappingConfirmed?: unknown;
  source?: string;
};

export async function POST(request: Request) {
  const parsed = await readAssistantJson(request);
  if (!parsed.ok) {
    return Response.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const body = parsed.body as PreviewBody;
  const campgroundId = body.campgroundId ?? "";
  const gate = await requireAssistantPark(campgroundId);
  if (!gate.ok) {
    return Response.json({ ok: false, code: gate.code }, { status: gate.status });
  }

  const kind = body.kind;
  let rows = body.rows;

  if (body.source === "csv") {
    if (!csvMappingConfirmed(body.mappingConfirmed)) {
      return Response.json(
        { ok: false, code: "mapping_unconfirmed" },
        { status: 400 },
      );
    }
    if (kind !== "pricing" && kind !== "availability") {
      return Response.json({ ok: false, code: "unknown_kind" }, { status: 400 });
    }
    const csvText = typeof body.csvText === "string" ? body.csvText : "";
    const inspected = inspectCsvUpload({
      filename: "upload.csv",
      text: csvText,
      byteLength: new TextEncoder().encode(csvText).byteLength,
    });
    if (!inspected.ok) {
      return Response.json({ ok: false, code: inspected.reason }, { status: 400 });
    }
    const table = parseCsv(csvText);
    if (!table) {
      return Response.json({ ok: false, code: "invalid_csv" }, { status: 400 });
    }
    const mapping = body.mapping ?? {};
    const issue = validateColumnMapping(kind, table.headers, mapping);
    if (issue) {
      return Response.json({ ok: false, code: issue }, { status: 400 });
    }
    const sites = await listAssistantSites(gate.supabase, campgroundId);
    const mapped = mapCsvRows({
      kind: kind as CsvKind,
      table,
      mapping,
      sites,
    });
    if (!mapped.ok) {
      return Response.json(
        { ok: false, code: mapped.reason, row: mapped.row ?? null },
        { status: 400 },
      );
    }
    rows = mapped.rows;
  }

  if (!Array.isArray(rows)) {
    return Response.json({ ok: false, code: "rows_required" }, { status: 400 });
  }
  if (rows.length === 0 || rows.length > PARK_OPS_CSV_MAX_ROWS) {
    return Response.json({ ok: false, code: "too_many_rows" }, { status: 400 });
  }

  if (kind === "pricing") {
    const priced = await gate.supabase.rpc("preview_bulk_site_pricing_rules", {
      p_campground_id: campgroundId,
      p_rows: rows,
    });
    if (priced.error) {
      return Response.json(
        { ok: false, code: "preview_failed", details: priced.error.message },
        { status: 400 },
      );
    }
    return Response.json({ ok: true, kind, rows, preview: priced.data });
  }

  if (kind === "availability") {
    const availability = await gate.supabase.rpc(
      "preview_bulk_site_availability_blocks",
      {
        p_campground_id: campgroundId,
        p_ops: rows,
      },
    );
    if (availability.error) {
      return Response.json(
        {
          ok: false,
          code: "preview_failed",
          details: availability.error.message,
        },
        { status: 400 },
      );
    }
    return Response.json({
      ok: true,
      kind,
      rows,
      preview: availability.data,
    });
  }

  return Response.json({ ok: false, code: "unknown_kind" }, { status: 400 });
}
