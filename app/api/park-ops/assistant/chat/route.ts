import { xai } from "@ai-sdk/xai";
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  tool,
  toUIMessageStream,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { csvMappingConfirmed } from "@/lib/park-ops-assistant/apply-gate";
import {
  inspectCsvUpload,
  mapCsvRows,
  parseCsv,
  validateColumnMapping,
  type CsvKind,
} from "@/lib/park-ops-assistant/csv";
import {
  PARK_OPS_ASSISTANT_MAX_HISTORY_CHARS,
  PARK_OPS_ASSISTANT_MAX_MESSAGE_CHARS,
  PARK_OPS_ASSISTANT_MAX_MESSAGES,
  PARK_OPS_CSV_MAX_BYTES,
  PARK_OPS_CSV_MAX_ROWS,
  resolveOwnerAssistantDailyCap,
  resolveOwnerAssistantModel,
} from "@/lib/park-ops-assistant/limits";
import {
  listAssistantSites,
  readAssistantJson,
  requireAssistantPark,
} from "@/lib/park-ops-assistant/session";

export const runtime = "nodejs";
export const maxDuration = 60;

type ChatBody = {
  messages?: UIMessage[];
  campgroundId?: string;
  locale?: string;
  csvFilename?: string;
  csvText?: string;
  kind?: string;
  mapping?: Record<string, string>;
  mappingConfirmed?: unknown;
};

function localeName(locale: string | undefined): string {
  if (locale === "fr") return "French";
  if (locale === "es") return "Spanish";
  return "English";
}

function messageChars(messages: UIMessage[]): number {
  let total = 0;
  for (const message of messages) {
    const encoded = JSON.stringify(message);
    if (encoded.length > PARK_OPS_ASSISTANT_MAX_MESSAGE_CHARS) {
      return PARK_OPS_ASSISTANT_MAX_HISTORY_CHARS + 1;
    }
    total += encoded.length;
  }
  return total;
}

export async function POST(request: Request) {
  const parsed = await readAssistantJson(request);
  if (!parsed.ok) {
    return Response.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const body = parsed.body as ChatBody;
  const campgroundId = body.campgroundId ?? "";
  const gate = await requireAssistantPark(campgroundId);
  if (!gate.ok) {
    return Response.json({ ok: false, code: gate.code }, { status: gate.status });
  }

  if (!process.env.XAI_API_KEY?.trim()) {
    return Response.json(
      { ok: false, code: "xai_unconfigured" },
      { status: 503 },
    );
  }

  const csvText = typeof body.csvText === "string" ? body.csvText : "";
  const csvFilename =
    typeof body.csvFilename === "string" ? body.csvFilename : "";
  const mapping = body.mapping ?? {};
  const mappingConfirmed = csvMappingConfirmed(body.mappingConfirmed);
  if (csvText) {
    const byteLength = new TextEncoder().encode(csvText).byteLength;
    const inspected = inspectCsvUpload({
      filename: csvFilename || "upload.csv",
      text: csvText,
      byteLength,
    });
    if (!inspected.ok || byteLength > PARK_OPS_CSV_MAX_BYTES) {
      return Response.json(
        { ok: false, code: inspected.ok ? "too_large" : inspected.reason },
        { status: 400 },
      );
    }
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (
    messages.length === 0 ||
    messages.length > PARK_OPS_ASSISTANT_MAX_MESSAGES ||
    messageChars(messages) > PARK_OPS_ASSISTANT_MAX_HISTORY_CHARS
  ) {
    return Response.json({ ok: false, code: "messages_too_large" }, { status: 400 });
  }

  let modelMessages;
  try {
    modelMessages = await convertToModelMessages(messages);
  } catch {
    return Response.json({ ok: false, code: "invalid_messages" }, { status: 400 });
  }

  const cap = resolveOwnerAssistantDailyCap(
    process.env.PARK_OPS_ASSISTANT_DAILY_CAP,
  );
  const claim = await gate.supabase.rpc("claim_park_ops_assistant_message", {
    p_campground_id: campgroundId,
    p_daily_cap: cap,
  });
  if (claim.error) {
    return Response.json(
      { ok: false, code: "cap_check_failed", details: claim.error.message },
      { status: 503 },
    );
  }
  const claimData = claim.data as {
    ok?: boolean;
    reason?: string;
    usage_id?: string;
  } | null;
  if (!claimData?.ok) {
    return Response.json(
      { ok: false, code: claimData?.reason ?? "daily_cap" },
      { status: 429 },
    );
  }

  const usageId = claimData.usage_id;
  const modelId = resolveOwnerAssistantModel(process.env.XAI_OWNER_MODEL);

  const result = streamText({
    model: xai(modelId),
    instructions: [
      `You are the Campy park-ops bulk-edit assistant for one campground (${campgroundId}).`,
      `Reply in ${localeName(body.locale)}.`,
      "You help with pricing-rule updates and availability blocks only.",
      "Never claim that a change was saved. You can only prepare a preview.",
      "The owner must click Apply in the page before any write happens.",
      "For a CSV upload, inspect headers and sample rows, propose a column mapping, and wait until the owner confirms that mapping in the page before calling a preview tool.",
      "Use list_sites before referring to site ids. Do not invent site ids.",
      "If a preview reports booking conflicts or invalid rows, explain them and do not suggest Apply.",
    ].join(" "),
    messages: modelMessages,
    stopWhen: isStepCount(6),
    tools: {
      list_sites: tool({
        description:
          "List sites in the current campground with id, name, base price, and pricing rules.",
        inputSchema: z.object({}),
        execute: async () => {
          const { data, error } = await gate.supabase
            .from("sites")
            .select("id, name, price_per_night_base, pricing_rules")
            .eq("campground_id", campgroundId)
            .order("name");
          if (error) return { ok: false, error: error.message };
          return { ok: true, sites: data ?? [] };
        },
      }),
      list_availability_blocks: tool({
        description: "List availability blocks for sites in the current campground.",
        inputSchema: z.object({}),
        execute: async () => {
          const sites = await listAssistantSites(gate.supabase, campgroundId);
          const ids = sites.map((site) => site.id);
          if (ids.length === 0) return { ok: true, blocks: [] };
          const { data, error } = await gate.supabase
            .from("site_availability_blocks")
            .select("id, site_id, starts_on, ends_on, note")
            .in("site_id", ids)
            .order("starts_on");
          if (error) return { ok: false, error: error.message };
          return { ok: true, blocks: data ?? [] };
        },
      }),
      inspect_uploaded_csv: tool({
        description:
          "Inspect the CSV the owner uploaded: headers, sample rows, and a suggested column mapping. Does not preview or write.",
        inputSchema: z.object({}),
        execute: async () => {
          if (!csvText) return { ok: false, reason: "no_csv" };
          return inspectCsvUpload({
            filename: csvFilename || "upload.csv",
            text: csvText,
            byteLength: new TextEncoder().encode(csvText).byteLength,
          });
        },
      }),
      preview_csv_mapping: tool({
        description:
          "Preview the uploaded CSV after the owner confirmed the column mapping in the page. Writes nothing.",
        inputSchema: z.object({
          kind: z.enum(["pricing", "availability"]),
        }),
        execute: async ({ kind: previewKind }) => {
          if (!mappingConfirmed) {
            return { ok: false, code: "mapping_unconfirmed" };
          }
          const table = parseCsv(csvText);
          if (!table) return { ok: false, code: "invalid_csv" };
          const issue = validateColumnMapping(previewKind, table.headers, mapping);
          if (issue) return { ok: false, code: issue };
          const sites = await listAssistantSites(gate.supabase, campgroundId);
          const mapped = mapCsvRows({
            kind: previewKind as CsvKind,
            table,
            mapping,
            sites,
          });
          if (!mapped.ok) return mapped;
          if (previewKind === "pricing") {
            const preview = await gate.supabase.rpc(
              "preview_bulk_site_pricing_rules",
              { p_campground_id: campgroundId, p_rows: mapped.rows },
            );
            if (preview.error) return { ok: false, error: preview.error.message };
            return {
              ok: true,
              kind: previewKind,
              rows: mapped.rows,
              preview: preview.data,
            };
          }
          const preview = await gate.supabase.rpc(
            "preview_bulk_site_availability_blocks",
            { p_campground_id: campgroundId, p_ops: mapped.rows },
          );
          if (preview.error) return { ok: false, error: preview.error.message };
          return {
            ok: true,
            kind: previewKind,
            rows: mapped.rows,
            preview: preview.data,
          };
        },
      }),
      preview_pricing_changes: tool({
        description:
          "Preview bulk pricing changes for this campground. Writes nothing.",
        inputSchema: z.object({
          rows: z
            .array(
              z.object({
                site_id: z.string(),
                price_per_night_base: z.number().optional(),
                pricing_rules: z.record(z.string(), z.unknown()).optional(),
              }),
            )
            .min(1)
            .max(PARK_OPS_CSV_MAX_ROWS),
        }),
        execute: async ({ rows }) => {
          const preview = await gate.supabase.rpc(
            "preview_bulk_site_pricing_rules",
            { p_campground_id: campgroundId, p_rows: rows },
          );
          if (preview.error) return { ok: false, error: preview.error.message };
          return { ok: true, kind: "pricing", rows, preview: preview.data };
        },
      }),
      preview_availability_changes: tool({
        description:
          "Preview bulk availability-block create, update, or delete. Writes nothing. Conflicts with pending or confirmed bookings are returned.",
        inputSchema: z.object({
          rows: z
            .array(
              z.object({
                op: z.enum(["create", "update", "delete"]),
                site_id: z.string().optional(),
                block_id: z.string().optional(),
                starts_on: z.string().optional(),
                ends_on: z.string().optional(),
                note: z.string().nullable().optional(),
              }),
            )
            .min(1)
            .max(PARK_OPS_CSV_MAX_ROWS),
        }),
        execute: async ({ rows }) => {
          const preview = await gate.supabase.rpc(
            "preview_bulk_site_availability_blocks",
            { p_campground_id: campgroundId, p_ops: rows },
          );
          if (preview.error) return { ok: false, error: preview.error.message };
          return {
            ok: true,
            kind: "availability",
            rows,
            preview: preview.data,
          };
        },
      }),
    },
    onEnd: async ({ usage, providerMetadata }) => {
      if (!usageId) return;
      const ticksRaw = providerMetadata?.xai?.["costInUsdTicks"];
      const ticks =
        typeof ticksRaw === "number" && Number.isFinite(ticksRaw)
          ? Math.trunc(ticksRaw)
          : null;
      const recorded = await gate.supabase.rpc("record_park_ops_assistant_usage", {
        p_usage_id: usageId,
        p_model: modelId,
        p_prompt_tokens: usage.inputTokens ?? null,
        p_completion_tokens: usage.outputTokens ?? null,
        p_total_tokens: usage.totalTokens ?? null,
        p_cost_in_usd_ticks: ticks,
      });
      if (recorded.error) {
        console.error("park ops assistant usage log failed", recorded.error.message);
      }
    },
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream }),
  });
}
