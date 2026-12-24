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
import { chatMessagesWithinLimits } from "@/lib/guest-assistant/chat-limits";
import {
  executeCheckAvailability,
  executeCreatePendingHold,
  executeListCampgroundSeasons,
  executeListCampgroundSites,
  executeQuotePrice,
  executeSearchCampgrounds,
} from "@/lib/guest-assistant/execute";
import {
  resolveGuestAssistantDailyCap,
  resolveGuestAssistantModel,
} from "@/lib/guest-assistant/limits";
import {
  readGuestAssistantJson,
  requireGuestAssistant,
} from "@/lib/guest-assistant/session";
import {
  parseCheckAvailabilityInput,
  parseCreateHoldInput,
  parseListSitesInput,
  parseQuotePriceInput,
  parseSearchCampgroundsInput,
} from "@/lib/guest-assistant/tools";

export const runtime = "nodejs";
export const maxDuration = 60;

type ChatBody = {
  messages?: UIMessage[];
  locale?: string;
};

function localeName(locale: string | undefined): string {
  if (locale === "fr") return "French";
  if (locale === "es") return "Spanish";
  return "English";
}

function toolFailure(parsed: { ok: false; code: string }) {
  return { ok: false, code: parsed.code };
}

export async function POST(request: Request) {
  const parsed = await readGuestAssistantJson(request);
  if (!parsed.ok) {
    return Response.json({ ok: false, code: "invalid_json" }, { status: 400 });
  }
  const body = parsed.body as ChatBody;
  const gate = await requireGuestAssistant();
  if (!gate.ok) {
    return Response.json({ ok: false, code: gate.code }, { status: gate.status });
  }

  if (!process.env.XAI_API_KEY?.trim()) {
    return Response.json(
      { ok: false, code: "xai_unconfigured" },
      { status: 503 },
    );
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (!chatMessagesWithinLimits(messages)) {
    return Response.json({ ok: false, code: "messages_too_large" }, { status: 400 });
  }

  let modelMessages;
  try {
    modelMessages = await convertToModelMessages(messages);
  } catch {
    return Response.json({ ok: false, code: "invalid_messages" }, { status: 400 });
  }

  const cap = resolveGuestAssistantDailyCap(
    process.env.GUEST_ASSISTANT_DAILY_CAP,
  );
  const claim = await gate.supabase.rpc("claim_guest_assistant_message", {
    p_daily_cap: cap,
  });
  if (claim.error) {
    console.error("guest assistant cap check failed", claim.error.message);
    return Response.json(
      { ok: false, code: "cap_check_failed" },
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
  const modelId = resolveGuestAssistantModel(process.env.XAI_GUEST_MODEL);

  const result = streamText({
    model: xai(modelId),
    instructions: [
      "You are the Campy guest booking assistant.",
      `Reply in ${localeName(body.locale)}.`,
      "Help a signed-in guest search campgrounds, check site availability, quote prices, and, only when the guest asks, create a pending booking hold.",
      "Use the provided tools. Do not invent campground ids, site ids, season ids, prices, or availability.",
      "Electrical outlets are exact. 15 A and 20 A are one low tier labeled 15/20 A (tool value 15). 30 A and 50 A are separate exact outlets. Never treat 20 A as its own outlet, and never say a site has 20 A unless the site lists 15/20 A and you are describing that low-tier plug.",
      "Each site lists its exact available outlets. A 30 A request needs a 30 A outlet on that site. A 50 A request needs a 50 A outlet.",
      "Rig length is stored and filtered in feet. If the guest uses metres, convert with the tools (pass rigUnit m). A site max_rig_length is the longest rig that site accepts, in feet.",
      "Site types are catalog codes such as TENT, RV, RV_AND_TENT, and LODGING. Pass those codes to search. Lodging usually has no rig-length filter.",
      "Nightly stays use inclusive check-in and last-night dates. Seasonal stays use stayType seasonal and a season id, not nightly dates. Do not mix seasonal and nightly checkout.",
      "search_campgrounds with stayType seasonal returns at most one season id per park. When a guest names a park or asks about seasonal options, call list_campground_seasons to get every active season id before checking availability or quoting.",
      "Quote prices with the currency returned by the tools. Do not invent a currency.",
      "After a matching available site or a pending hold, give the checkoutHref from the tool result so the guest can open the normal booking page.",
      "Never confirm a booking, never take or simulate payment, and never tell the guest a stay is confirmed. A pending hold is not a confirmed booking.",
      "Call create_pending_hold only when the guest explicitly asks to hold or book a site. Set guestAsked true only then.",
    ].join(" "),
    messages: modelMessages,
    stopWhen: isStepCount(8),
    tools: {
      search_campgrounds: tool({
        description:
          "Search active campgrounds with the signed-in guest session. Optional nightly dates, party, site types, rig length, and exact outlet amps (15 for 15/20 A, 30, 50).",
        inputSchema: z.object({
          q: z.string().optional(),
          province: z.string().optional(),
          country: z.string().optional(),
          stayType: z.enum(["nightly", "seasonal"]).optional(),
          checkIn: z.string().optional(),
          lastNight: z.string().optional(),
          guests: z.number().int().optional(),
          adults: z.number().int().optional(),
          childAges: z.array(z.number().int()).optional(),
          pets: z.number().int().optional(),
          siteTypes: z.array(z.string()).optional(),
          rigLength: z.union([z.number(), z.string()]).optional(),
          rigUnit: z.enum(["ft", "m"]).optional(),
          amps: z.array(z.union([z.number(), z.string()])).optional(),
          water: z.boolean().optional(),
          sewer: z.boolean().optional(),
        }),
        execute: async (input) => {
          const parsedInput = parseSearchCampgroundsInput(input);
          if (!parsedInput.ok) return toolFailure(parsedInput);
          return executeSearchCampgrounds(gate.supabase, parsedInput.value);
        },
      }),
      list_campground_sites: tool({
        description:
          "List sites at one active campground, including site type, max rig length in feet, exact outlet amps, and whether the list was truncated.",
        inputSchema: z.object({
          campgroundId: z.string(),
        }),
        execute: async (input) => {
          const parsedInput = parseListSitesInput(input);
          if (!parsedInput.ok) return toolFailure(parsedInput);
          return executeListCampgroundSites(
            gate.supabase,
            parsedInput.value.campgroundId,
          );
        },
      }),
      list_campground_seasons: tool({
        description:
          "List active bookable seasons and seasonal-eligible sites for one campground, including season ids, dates, season-total rates, and availability.",
        inputSchema: z.object({
          campgroundId: z.string(),
        }),
        execute: async (input) => {
          const parsedInput = parseListSitesInput(input);
          if (!parsedInput.ok) return toolFailure(parsedInput);
          return executeListCampgroundSeasons(
            gate.supabase,
            parsedInput.value.campgroundId,
          );
        },
      }),
      check_site_availability: tool({
        description:
          "Check whether one site is free for a nightly stay or a seasonal season. Nightly availability uses quote_nightly_site; seasonal uses seasonal_site_is_available.",
        inputSchema: z.object({
          campgroundId: z.string(),
          siteId: z.string(),
          stayType: z.enum(["nightly", "seasonal"]).optional(),
          checkIn: z.string().optional(),
          lastNight: z.string().optional(),
          seasonId: z.string().optional(),
          guests: z.number().int().optional(),
          adults: z.number().int().optional(),
          childAges: z.array(z.number().int()).optional(),
          pets: z.number().int().optional(),
        }),
        execute: async (input) => {
          const parsedInput = parseCheckAvailabilityInput(input);
          if (!parsedInput.ok) return toolFailure(parsedInput);
          return executeCheckAvailability(gate.supabase, parsedInput.value);
        },
      }),
      quote_price: tool({
        description:
          "Quote a nightly stay total or a seasonal season-total rate for one site, including the park currency. Does not create a hold.",
        inputSchema: z.object({
          campgroundId: z.string(),
          siteId: z.string(),
          stayType: z.enum(["nightly", "seasonal"]).optional(),
          checkIn: z.string().optional(),
          lastNight: z.string().optional(),
          seasonId: z.string().optional(),
          guests: z.number().int().optional(),
          adults: z.number().int().optional(),
          childAges: z.array(z.number().int()).optional(),
          pets: z.number().int().optional(),
        }),
        execute: async (input) => {
          const parsedInput = parseQuotePriceInput(input);
          if (!parsedInput.ok) return toolFailure(parsedInput);
          return executeQuotePrice(gate.supabase, parsedInput.value);
        },
      }),
      create_pending_hold: tool({
        description:
          "Create a pending booking hold only when the guest asked to hold or book. Never confirms or charges. Returns the normal checkout path.",
        inputSchema: z.object({
          campgroundId: z.string(),
          siteId: z.string(),
          stayType: z.enum(["nightly", "seasonal"]).optional(),
          checkIn: z.string().optional(),
          lastNight: z.string().optional(),
          seasonId: z.string().optional(),
          guests: z.number().int().optional(),
          adults: z.number().int().optional(),
          childAges: z.array(z.number().int()).optional(),
          pets: z.number().int().optional(),
          guestAsked: z.boolean(),
        }),
        execute: async (input) => {
          const parsedInput = parseCreateHoldInput(input);
          if (!parsedInput.ok) return toolFailure(parsedInput);
          return executeCreatePendingHold(gate.supabase, parsedInput.value);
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
      const recorded = await gate.supabase.rpc("record_guest_assistant_usage", {
        p_usage_id: usageId,
        p_model: modelId,
        p_prompt_tokens: usage.inputTokens ?? null,
        p_completion_tokens: usage.outputTokens ?? null,
        p_total_tokens: usage.totalTokens ?? null,
        p_cost_in_usd_ticks: ticks,
      });
      if (recorded.error) {
        console.error("guest assistant usage log failed", recorded.error.message);
      }
    },
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream }),
  });
}
