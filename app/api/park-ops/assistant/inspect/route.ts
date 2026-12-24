import { inspectCsvUpload } from "@/lib/park-ops-assistant/csv";
import { PARK_OPS_CSV_MAX_BYTES } from "@/lib/park-ops-assistant/limits";
import {
  readAssistantJson,
  requireAssistantPark,
} from "@/lib/park-ops-assistant/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const parsed = await readAssistantJson(request);
  if (!parsed.ok) {
    return Response.json({ ok: false, reason: "invalid_csv" }, { status: 400 });
  }
  const body = parsed.body as {
    campgroundId?: string;
    filename?: string;
    text?: string;
  };
  const campgroundId = body.campgroundId ?? "";
  const gate = await requireAssistantPark(campgroundId);
  if (!gate.ok) {
    return Response.json({ ok: false, code: gate.code }, { status: gate.status });
  }

  const filename = typeof body.filename === "string" ? body.filename : "";
  const text = typeof body.text === "string" ? body.text : "";
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > PARK_OPS_CSV_MAX_BYTES) {
    return Response.json({ ok: false, reason: "too_large" }, { status: 400 });
  }

  const inspected = inspectCsvUpload({ filename, text, byteLength });
  if (!inspected.ok) {
    return Response.json(inspected, { status: 400 });
  }
  return Response.json(inspected);
}
