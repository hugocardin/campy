import { authorizeCronRequest } from "@/lib/cron-auth";
import {
  fetchFrankfurterRates,
  flattenExchangeRates,
} from "@/lib/currency-exchange-refresh";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";

export const runtime = "nodejs";
export const maxDuration = 30;

async function handleCron(request: Request): Promise<Response> {
  if (!authorizeCronRequest(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const fetched = await fetchFrankfurterRates();
  if (!fetched) {
    return Response.json({
      ok: true,
      refreshed: false,
      fallback: true,
    });
  }

  try {
    const admin = getSupabaseAdmin();
    const rows = flattenExchangeRates(
      fetched.rates,
      fetched.rateDate,
      "frankfurter",
    ).map((row) => ({
      ...row,
      updated_at: new Date().toISOString(),
    }));
    const { error } = await admin
      .from("currency_exchange_rates")
      .upsert(rows, { onConflict: "base_currency,quote_currency" });
    if (error) {
      console.error("[currency-exchange-rates] upsert failed", error.message);
      return Response.json({
        ok: true,
        refreshed: false,
        fallback: true,
      });
    }
    return Response.json({
      ok: true,
      refreshed: true,
      rateDate: fetched.rateDate,
    });
  } catch (error) {
    console.error("[currency-exchange-rates] refresh threw", error);
    return Response.json({
      ok: true,
      refreshed: false,
      fallback: true,
    });
  }
}

/**
 * Daily FX cache refresh. Soft-fails to the last stored (or seeded) rate.
 * Vercel Cron sends GET; Bearer CRON_SECRET is required.
 */
export async function GET(request: Request): Promise<Response> {
  return handleCron(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleCron(request);
}
